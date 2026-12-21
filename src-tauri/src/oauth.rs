//! Calendar account sign-in and the authenticated HTTP proxy used by the sync engine
//! (src/features/calendar/sync).
//!
//! - OAuth 2.0 installed-app flow: PKCE (S256) + a one-shot loopback listener on 127.0.0.1 (and ::1
//!   on the same port, since `localhost` may resolve to IPv6). The system browser does the sign-in.
//! - Refresh tokens (and the Google client secret) live in Windows Credential Manager via `keyring`.
//!   Access tokens are only kept in memory. Tokens never reach the webview and are never logged.
//! - `cal_api` injects the bearer token, refreshes when the token is about to expire or on a 401,
//!   and serializes refreshes per account. It only talks to the account's own API hosts.
use std::{
    collections::HashMap,
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const KEYRING_SERVICE: &str = "Noir Calendar Sync";
/// Credential Manager blobs max out at 2560 bytes; Microsoft refresh tokens can come close.
const CHUNK: usize = 2000;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Refresh this long before the provider's stated expiry.
const EXPIRY_SKEW_MS: i64 = 90_000;

// ---- errors -----------------------------------------------------------------------------------------

/// Serialized to JS as `{ code, message }`. Codes: invalid_input, cancelled, timeout, denied,
/// reauth_required, network, server, rate_limited, keyring, provider, forbidden_host, not_connected, io.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct CmdError {
    code: &'static str,
    message: String,
}

impl CmdError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

type Res<T> = Result<T, CmdError>;

/// Account ids are UUIDs minted by `oauth_connect`; anything else must not reach the keyring.
fn check_account_id(id: &str) -> Res<()> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| CmdError::new("invalid_input", "Unknown account id."))
}

// ---- providers ----------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    Outlook,
}

impl Provider {
    fn parse(s: &str) -> Res<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "google" => Ok(Self::Google),
            "outlook" | "microsoft" => Ok(Self::Outlook),
            other => Err(CmdError::new("invalid_input", format!("Unknown calendar provider \"{other}\"."))),
        }
    }

    fn auth_url(self) -> &'static str {
        match self {
            Self::Google => "https://accounts.google.com/o/oauth2/v2/auth",
            Self::Outlook => "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        }
    }

    fn token_url(self) -> &'static str {
        match self {
            Self::Google => "https://oauth2.googleapis.com/token",
            Self::Outlook => "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        }
    }

    fn scopes(self) -> &'static str {
        match self {
            Self::Google => "openid email https://www.googleapis.com/auth/calendar",
            Self::Outlook => "offline_access User.Read Calendars.ReadWrite",
        }
    }

    /// Google desktop clients accept any loopback path; Entra matches the registered `http://localhost`
    /// (port ignored, path must match), so Outlook uses the bare origin.
    fn redirect_uri(self, port: u16) -> String {
        match self {
            Self::Google => format!("http://127.0.0.1:{port}/"),
            Self::Outlook => format!("http://localhost:{port}"),
        }
    }

    /// Hosts `cal_api` may send this provider's bearer token to.
    fn allows_host(self, host: &str) -> bool {
        match self {
            Self::Google => matches!(host, "www.googleapis.com" | "openidconnect.googleapis.com"),
            Self::Outlook => host == "graph.microsoft.com",
        }
    }
}

// ---- PKCE + URLs (pure, unit-tested) --------------------------------------------------------------------

fn random_urlsafe(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("OS random number generator unavailable");
    URL_SAFE_NO_PAD.encode(buf)
}

/// RFC 7636 S256 challenge for a verifier.
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// A fresh (verifier, challenge) pair. 32 random bytes give a 43-character verifier.
pub fn pkce_pair() -> (String, String) {
    let verifier = random_urlsafe(32);
    let challenge = pkce_challenge(&verifier);
    (verifier, challenge)
}

pub fn build_auth_url(provider: Provider, client_id: &str, redirect_uri: &str, challenge: &str, state: &str) -> String {
    let mut params: Vec<(&str, &str)> = vec![
        ("client_id", client_id),
        ("response_type", "code"),
        ("redirect_uri", redirect_uri),
        ("scope", provider.scopes()),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("state", state),
    ];
    match provider {
        Provider::Google => params.extend([("access_type", "offline"), ("prompt", "consent")]),
        Provider::Outlook => params.extend([("response_mode", "query"), ("prompt", "select_account")]),
    }
    url::Url::parse_with_params(provider.auth_url(), &params).expect("static auth URL").to_string()
}

fn form_body(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// What the browser sent to the loopback listener.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    Code(String),
    Error(String),
    /// Some other request (favicon, a stray probe, a wrong `state`): answer it and keep waiting.
    Ignore,
}

/// Parse the request line of an HTTP request (`GET /?code=..&state=.. HTTP/1.1`).
pub fn parse_callback(request: &str, expected_state: &str) -> Callback {
    let target = request.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("");
    let Ok(url) = url::Url::parse(&format!("http://localhost{target}")) else { return Callback::Ignore };
    let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
    if q.get("state").map(String::as_str) != Some(expected_state) {
        return Callback::Ignore;
    }
    if let Some(err) = q.get("error") {
        let desc = q.get("error_description").cloned().unwrap_or_default();
        return Callback::Error(if desc.is_empty() { err.clone() } else { format!("{err}: {desc}") });
    }
    match q.get("code") {
        Some(code) if !code.is_empty() => Callback::Code(code.clone()),
        _ => Callback::Ignore,
    }
}

/// Split a secret into Credential Manager-sized chunks on char boundaries.
pub fn split_chunks(s: &str, max: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = s;
    while !rest.is_empty() {
        let mut end = rest.len().min(max);
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        out.push(&rest[..end]);
        rest = &rest[end..];
    }
    out
}

// ---- secret store (Windows Credential Manager) ------------------------------------------------------------

fn entry(key: &str) -> Res<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, key).map_err(|e| CmdError::new("keyring", format!("Credential Manager: {e}")))
}

fn chunk_count(key: &str) -> Res<usize> {
    match entry(key)?.get_password() {
        Ok(n) => Ok(n.parse().unwrap_or(0)),
        Err(keyring::Error::NoEntry) => Ok(0),
        Err(e) => Err(CmdError::new("keyring", format!("Credential Manager: {e}"))),
    }
}

fn secret_put(key: &str, value: &str) -> Res<()> {
    let old = chunk_count(key)?;
    let parts = split_chunks(value, CHUNK);
    for (i, part) in parts.iter().enumerate() {
        entry(&format!("{key}#{i}"))?
            .set_secret(part.as_bytes())
            .map_err(|e| CmdError::new("keyring", format!("Credential Manager: {e}")))?;
    }
    entry(key)?
        .set_password(&parts.len().to_string())
        .map_err(|e| CmdError::new("keyring", format!("Credential Manager: {e}")))?;
    for i in parts.len()..old {
        let _ = entry(&format!("{key}#{i}")).map(|e| e.delete_credential());
    }
    Ok(())
}

fn secret_get(key: &str) -> Res<Option<String>> {
    let n = chunk_count(key)?;
    if n == 0 {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    for i in 0..n {
        match entry(&format!("{key}#{i}"))?.get_secret() {
            Ok(b) => bytes.extend(b),
            Err(keyring::Error::NoEntry) => return Ok(None),
            Err(e) => return Err(CmdError::new("keyring", format!("Credential Manager: {e}"))),
        }
    }
    String::from_utf8(bytes).map(Some).map_err(|_| CmdError::new("keyring", "Stored credential is corrupt."))
}

fn secret_delete(key: &str) {
    let n = chunk_count(key).unwrap_or(0);
    for i in 0..n.max(1) {
        let _ = entry(&format!("{key}#{i}")).map(|e| e.delete_credential());
    }
    let _ = entry(key).map(|e| e.delete_credential());
}

fn account_key(account_id: &str) -> String {
    format!("account:{account_id}")
}
fn client_secret_key(provider: Provider) -> String {
    format!("client-secret:{}", if provider == Provider::Google { "google" } else { "outlook" })
}

#[derive(Serialize, Deserialize, Clone)]
struct StoredAccount {
    provider: Provider,
    client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_secret: Option<String>,
    refresh_token: String,
}

fn load_account(account_id: &str) -> Res<StoredAccount> {
    let raw = secret_get(&account_key(account_id))?
        .ok_or_else(|| CmdError::new("not_connected", "This account isn't signed in. Reconnect it in Settings → Accounts."))?;
    serde_json::from_str(&raw).map_err(|_| CmdError::new("keyring", "Stored credential is corrupt. Reconnect the account."))
}

fn save_account(account_id: &str, acc: &StoredAccount) -> Res<()> {
    let raw = serde_json::to_string(acc).map_err(|e| CmdError::new("io", e.to_string()))?;
    secret_put(&account_key(account_id), &raw)
}

// ---- in-memory state --------------------------------------------------------------------------------------

struct AccessToken {
    token: String,
    expires_at_ms: i64,
}

#[derive(Default)]
struct OAuthState {
    tokens: Mutex<HashMap<String, AccessToken>>,
    refresh_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Cancel flag of the sign-in currently waiting for the browser.
    pending: Mutex<Option<Arc<AtomicBool>>>,
}

fn state() -> &'static OAuthState {
    static S: OnceLock<OAuthState> = OnceLock::new();
    S.get_or_init(OAuthState::default)
}

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        // reqwest is built with `rustls-no-provider`; ring is the process-wide crypto provider. (Its
        // deprecation only concerns post-quantum key exchange; aws-lc-rs would need CMake/NASM here.)
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder()
            .user_agent(concat!("Noir/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(60))
            .build()
            .expect("HTTP client")
    })
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn net_err(e: reqwest::Error) -> CmdError {
    // reqwest errors carry the URL, never headers or bodies, so they're safe to surface.
    CmdError::new("network", format!("Network error: {}", e.without_url()))
}

// ---- token endpoint ---------------------------------------------------------------------------------------

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    expires_in: Option<i64>,
    refresh_token: Option<String>,
    scope: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

async fn token_request(provider: Provider, pairs: &[(&str, &str)]) -> Res<TokenResponse> {
    let resp = http()
        .post(provider.token_url())
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json")
        .body(form_body(pairs))
        .send()
        .await
        .map_err(net_err)?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(net_err)?;
    let parsed: TokenResponse = serde_json::from_str(&text).map_err(|_| {
        // A proxy / outage page instead of JSON: try again later.
        CmdError::new("server", format!("Unexpected answer from the sign-in server (HTTP {status})."))
    })?;
    if let Some(err) = parsed.error.as_deref() {
        let desc = parsed.error_description.as_deref().unwrap_or("").lines().next().unwrap_or("").to_string();
        let code = token_error_code(status, Some(err));
        return Err(CmdError::new(code, if desc.is_empty() { err.to_string() } else { format!("{err}: {desc}") }));
    }
    if !(200..300).contains(&status) || parsed.access_token.is_none() {
        return Err(CmdError::new(token_error_code(status, None), format!("The sign-in server answered HTTP {status}.")));
    }
    Ok(parsed)
}

/// Error code for a failed token request. Transient failures (5xx, `server_error`,
/// `temporarily_unavailable`, throttling) must stay retryable ("server" / "rate_limited") so the sync
/// queue keeps pending edits instead of dropping them; only a dead grant asks for a reconnect.
fn token_error_code(status: u16, error: Option<&str>) -> &'static str {
    match error {
        Some("invalid_grant" | "interaction_required") => "reauth_required",
        Some("server_error" | "temporarily_unavailable") => "server",
        Some("slow_down") => "rate_limited",
        _ if status == 429 => "rate_limited",
        _ if status >= 500 => "server",
        _ => "provider",
    }
}

fn cache_token(account_id: &str, t: &TokenResponse) -> String {
    let token = t.access_token.clone().unwrap_or_default();
    let expires_at_ms = now_ms() + t.expires_in.unwrap_or(3600) * 1000 - EXPIRY_SKEW_MS;
    state()
        .tokens
        .lock()
        .unwrap()
        .insert(account_id.to_string(), AccessToken { token: token.clone(), expires_at_ms });
    token
}

/// A valid access token. `stale` is a token the caller saw rejected (401): a cached token equal to it
/// is refreshed even if not yet expired. Refreshes are serialized per account, so concurrent callers
/// share one refresh.
async fn access_token(account_id: &str, stale: Option<&str>) -> Res<String> {
    let lock = {
        let mut locks = state().refresh_locks.lock().unwrap();
        locks.entry(account_id.to_string()).or_default().clone()
    };
    let _guard = lock.lock().await;
    {
        let tokens = state().tokens.lock().unwrap();
        if let Some(t) = tokens.get(account_id) {
            if t.expires_at_ms > now_ms() && stale != Some(t.token.as_str()) {
                return Ok(t.token.clone());
            }
        }
    }
    let mut acc = load_account(account_id)?;
    let mut pairs = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", acc.refresh_token.as_str()),
        ("client_id", acc.client_id.as_str()),
    ];
    if let Some(secret) = acc.client_secret.as_deref() {
        pairs.push(("client_secret", secret));
    }
    if acc.provider == Provider::Outlook {
        pairs.push(("scope", Provider::Outlook.scopes()));
    }
    let result = token_request(acc.provider, &pairs).await;
    let t = match result {
        Ok(t) => t,
        Err(e) => {
            state().tokens.lock().unwrap().remove(account_id);
            return Err(e);
        }
    };
    // Microsoft rotates refresh tokens; keep the newest.
    if let Some(rt) = t.refresh_token.as_deref() {
        if rt != acc.refresh_token {
            acc.refresh_token = rt.to_string();
            save_account(account_id, &acc)?;
        }
    }
    Ok(cache_token(account_id, &t))
}

// ---- loopback listener -------------------------------------------------------------------------------------

fn page(message: &str) -> String {
    let msg = message.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Noir</title><style>\
html,body{{height:100%;margin:0;background:#000;color:#fff;font:15px/1.6 \"Segoe UI\",system-ui,sans-serif}}\
body{{display:grid;place-items:center}}main{{text-align:center;padding:24px;max-width:420px}}\
h1{{font-size:13px;letter-spacing:.35em;margin:0 0 20px;font-weight:700}}p{{margin:0;color:#bdbdbd}}\
</style></head><body><main><h1>NOIR</h1><p>{msg}</p></main></body></html>"
    )
}

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn read_request(stream: &mut TcpStream) -> String {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    while buf.len() < 16 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

struct Loopback {
    listeners: Vec<TcpListener>,
    port: u16,
}

fn bind_loopback() -> Res<Loopback> {
    let io = |e: std::io::Error| CmdError::new("io", format!("Couldn't open a local port for sign-in: {e}"));
    let v4 = TcpListener::bind(("127.0.0.1", 0)).map_err(io)?;
    let port = v4.local_addr().map_err(io)?.port();
    let mut listeners = vec![v4];
    if let Ok(v6) = TcpListener::bind(("::1", port)) {
        listeners.push(v6);
    }
    for l in &listeners {
        l.set_nonblocking(true).map_err(io)?;
    }
    Ok(Loopback { listeners, port })
}

/// Block until the browser hits the loopback with our `state`, the user cancels, or time runs out.
fn wait_for_code(lb: Loopback, expected_state: &str, cancel: &AtomicBool) -> Res<String> {
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(CmdError::new("cancelled", "Sign-in was cancelled."));
        }
        if Instant::now() > deadline {
            return Err(CmdError::new("timeout", "Sign-in timed out. Try connecting again."));
        }
        let mut idle = true;
        for l in &lb.listeners {
            match l.accept() {
                Ok((mut stream, _)) => {
                    idle = false;
                    let req = read_request(&mut stream);
                    match parse_callback(&req, expected_state) {
                        Callback::Code(code) => {
                            respond(&mut stream, "200 OK", &page("You're connected. You can close this tab and return to Noir."));
                            return Ok(code);
                        }
                        Callback::Error(msg) => {
                            respond(&mut stream, "200 OK", &page("Sign-in didn't finish. You can close this tab and try again from Noir."));
                            return Err(CmdError::new("denied", msg));
                        }
                        Callback::Ignore => respond(&mut stream, "404 Not Found", &page("Nothing here.")),
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => {}
                Err(_) => {}
            }
        }
        if idle {
            std::thread::sleep(Duration::from_millis(120));
        }
    }
}

// ---- profile ----------------------------------------------------------------------------------------------

async fn fetch_profile(provider: Provider, token: &str) -> Res<(String, String)> {
    let url = match provider {
        Provider::Google => "https://openidconnect.googleapis.com/v1/userinfo",
        Provider::Outlook => "https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName",
    };
    let resp = http().get(url).bearer_auth(token).send().await.map_err(net_err)?;
    if !resp.status().is_success() {
        return Err(CmdError::new("provider", format!("Couldn't read the account profile (HTTP {}).", resp.status().as_u16())));
    }
    let v: serde_json::Value = serde_json::from_str(&resp.text().await.map_err(net_err)?)
        .map_err(|_| CmdError::new("provider", "Couldn't read the account profile."))?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    Ok(match provider {
        Provider::Google => {
            let email = s("email");
            let name = s("name");
            (email.clone(), if name.is_empty() { email } else { name })
        }
        Provider::Outlook => {
            let email = if s("mail").is_empty() { s("userPrincipalName") } else { s("mail") };
            let name = s("displayName");
            (email.clone(), if name.is_empty() { email } else { name })
        }
    })
}

// ---- commands ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    account_id: String,
    provider: Provider,
    email: String,
    display_name: String,
}

/// Run the browser sign-in and store the account's refresh token. Google needs a client secret: pass it
/// once and it is kept in Credential Manager; later calls may omit it.
///
/// Every account keeps its own client id + secret (`StoredAccount`), which is all a refresh needs, so
/// accounts made with Noir's built-in credentials and with the user's own coexist. `persist_secret:
/// false` (built-in credentials) leaves the provider-wide saved secret (the user's own) untouched.
#[tauri::command]
pub async fn oauth_connect(
    app: AppHandle,
    provider: String,
    client_id: String,
    client_secret: Option<String>,
    persist_secret: Option<bool>,
) -> Res<ConnectResult> {
    let provider = Provider::parse(&provider)?;
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err(CmdError::new("invalid_input", "Enter the client ID first."));
    }
    let typed_secret = client_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let client_secret = match (provider, typed_secret.clone()) {
        (Provider::Google, Some(s)) => Some(s),
        (Provider::Google, None) => Some(
            secret_get(&client_secret_key(provider))?
                .ok_or_else(|| CmdError::new("invalid_input", "Google needs the client secret too."))?,
        ),
        (Provider::Outlook, _) => None,
    };

    // A new sign-in replaces any that is still waiting for the browser.
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(prev) = state().pending.lock().unwrap().replace(cancel.clone()) {
        prev.store(true, Ordering::SeqCst);
    }

    let lb = bind_loopback()?;
    let redirect_uri = provider.redirect_uri(lb.port);
    let (verifier, challenge) = pkce_pair();
    let csrf = random_urlsafe(24);
    let auth_url = build_auth_url(provider, &client_id, &redirect_uri, &challenge, &csrf);
    app.opener()
        .open_url(auth_url, None::<&str>)
        .map_err(|e| CmdError::new("io", format!("Couldn't open the browser: {e}")))?;

    let flag = cancel.clone();
    let waited = tauri::async_runtime::spawn_blocking(move || wait_for_code(lb, &csrf, &flag))
        .await
        .map_err(|e| CmdError::new("io", e.to_string()))?;
    {
        let mut pending = state().pending.lock().unwrap();
        if pending.as_ref().is_some_and(|p| Arc::ptr_eq(p, &cancel)) {
            *pending = None;
        }
    }
    if !matches!(&waited, Err(e) if e.code == "cancelled") {
        crate::show_main_window(&app);
    }
    let code = waited?;

    let mut pairs = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("client_id", client_id.as_str()),
        ("code_verifier", verifier.as_str()),
    ];
    if let Some(secret) = client_secret.as_deref() {
        pairs.push(("client_secret", secret));
    }
    if provider == Provider::Outlook {
        pairs.push(("scope", provider.scopes()));
    }
    let tokens = token_request(provider, &pairs).await?;
    if provider == Provider::Google && !tokens.scope.as_deref().unwrap_or("").contains("/auth/calendar") {
        return Err(CmdError::new("denied", "Calendar access wasn't granted. Connect again and tick the Google Calendar box."));
    }
    let refresh_token = tokens.refresh_token.clone().ok_or_else(|| {
        CmdError::new("provider", "The provider didn't return a refresh token. Remove Noir's access from your account settings and connect again.")
    })?;
    let access = tokens.access_token.clone().unwrap_or_default();
    let (email, display_name) = fetch_profile(provider, &access).await?;

    let account_id = uuid::Uuid::new_v4().to_string();
    save_account(&account_id, &StoredAccount { provider, client_id, client_secret, refresh_token })?;
    if let (Provider::Google, Some(s), true) = (provider, typed_secret, persist_secret.unwrap_or(true)) {
        secret_put(&client_secret_key(provider), &s)?;
    }
    cache_token(&account_id, &tokens);
    Ok(ConnectResult { account_id, provider, email, display_name })
}

/// Stop a sign-in that is waiting for the browser.
#[tauri::command]
pub fn oauth_cancel() {
    if let Some(flag) = state().pending.lock().unwrap().take() {
        flag.store(true, Ordering::SeqCst);
    }
}

/// Forget an account's tokens. With `revoke` (default true) Google's grant is revoked too.
#[tauri::command]
pub async fn oauth_disconnect(account_id: String, revoke: Option<bool>) -> Res<()> {
    check_account_id(&account_id)?;
    let stored = load_account(&account_id).ok();
    state().tokens.lock().unwrap().remove(&account_id);
    state().refresh_locks.lock().unwrap().remove(&account_id);
    secret_delete(&account_key(&account_id));
    if let (Some(acc), true) = (stored, revoke.unwrap_or(true)) {
        if acc.provider == Provider::Google {
            // Best effort; Microsoft has no revocation endpoint for public clients.
            let _ = http()
                .post("https://oauth2.googleapis.com/revoke")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(form_body(&[("token", acc.refresh_token.as_str())]))
                .send()
                .await;
        }
    }
    Ok(())
}

/// Move the credentials of a fresh sign-in (`from`) onto an existing account id (`to`), e.g. when the
/// user reconnects an account that is already in Noir.
#[tauri::command]
pub fn oauth_adopt(from: String, to: String) -> Res<()> {
    check_account_id(&from)?;
    check_account_id(&to)?;
    let acc = load_account(&from)?;
    save_account(&to, &acc)?;
    secret_delete(&account_key(&from));
    let mut tokens = state().tokens.lock().unwrap();
    if let Some(t) = tokens.remove(&from) {
        tokens.insert(to, t);
    } else {
        tokens.remove(&to);
    }
    Ok(())
}

/// Whether credentials exist for an account (false means it must be reconnected).
#[tauri::command]
pub fn oauth_has_account(account_id: String) -> Res<bool> {
    Ok(secret_get(&account_key(&account_id))?.is_some())
}

/// Whether a client secret is saved for the provider (the Settings field shows "Saved").
#[tauri::command]
pub fn oauth_has_client_secret(provider: String) -> Res<bool> {
    Ok(secret_get(&client_secret_key(Provider::parse(&provider)?))?.is_some())
}

#[tauri::command]
pub fn oauth_clear_client_secret(provider: String) -> Res<()> {
    secret_delete(&client_secret_key(Provider::parse(&provider)?));
    Ok(())
}

/// Open a provider console page (setup instructions) in the system browser. Allowlisted hosts only.
#[tauri::command]
pub fn oauth_open_link(app: AppHandle, url: String) -> Res<()> {
    let parsed = url::Url::parse(&url).map_err(|_| CmdError::new("invalid_input", "Bad link."))?;
    let host = parsed.host_str().unwrap_or("");
    const ALLOWED: &[&str] = &[
        "console.cloud.google.com",
        "developers.google.com",
        "support.google.com",
        "myaccount.google.com",
        "entra.microsoft.com",
        "portal.azure.com",
        "learn.microsoft.com",
        "account.live.com",
        "myapps.microsoft.com",
    ];
    if parsed.scheme() != "https" || !ALLOWED.contains(&host) {
        return Err(CmdError::new("forbidden_host", "That link isn't allowed."));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| CmdError::new("io", e.to_string()))
}

#[derive(Serialize)]
pub struct ApiResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: String,
}

/// Authenticated HTTPS request on behalf of an account. The URL must be on the account's API host.
#[tauri::command]
pub async fn cal_api(
    account_id: String,
    method: String,
    url: String,
    body: Option<String>,
    headers: Option<HashMap<String, String>>,
) -> Res<ApiResponse> {
    let parsed = url::Url::parse(&url).map_err(|_| CmdError::new("invalid_input", "Bad URL."))?;
    let provider = load_account(&account_id)?.provider;
    if parsed.scheme() != "https" || !provider.allows_host(parsed.host_str().unwrap_or("")) {
        return Err(CmdError::new("forbidden_host", "That host isn't allowed for this account."));
    }
    let method = reqwest::Method::from_bytes(method.to_ascii_uppercase().as_bytes())
        .map_err(|_| CmdError::new("invalid_input", "Bad HTTP method."))?;
    let headers = headers.unwrap_or_default();

    let send = |token: String| {
        let mut req = http().request(method.clone(), parsed.clone()).bearer_auth(token).header("Accept", "application/json");
        let mut has_ct = false;
        for (k, v) in &headers {
            if k.eq_ignore_ascii_case("authorization") || k.eq_ignore_ascii_case("host") {
                continue;
            }
            has_ct |= k.eq_ignore_ascii_case("content-type");
            req = req.header(k.as_str(), v.as_str());
        }
        if let Some(b) = body.clone() {
            if !has_ct {
                req = req.header("Content-Type", "application/json");
            }
            req = req.body(b);
        }
        req.send()
    };

    let token = access_token(&account_id, None).await?;
    let mut resp = send(token.clone()).await.map_err(net_err)?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let fresh = access_token(&account_id, Some(&token)).await?;
        resp = send(fresh).await.map_err(net_err)?;
    }
    let status = resp.status().as_u16();
    let headers = resp
        .headers()
        .iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_ascii_lowercase(), v.to_string())))
        .collect();
    let body = resp.text().await.map_err(net_err)?;
    Ok(ApiResponse { status, headers, body })
}

// ---- tests ------------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_appendix_b() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn pkce_pair_is_valid_and_random() {
        let (v1, c1) = pkce_pair();
        let (v2, _) = pkce_pair();
        assert_eq!(v1.len(), 43);
        assert!(v1.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(v1, v2);
        assert_eq!(c1, pkce_challenge(&v1));
    }

    fn query(url: &str) -> HashMap<String, String> {
        url::Url::parse(url).unwrap().query_pairs().into_owned().collect()
    }

    #[test]
    fn google_auth_url() {
        let u = build_auth_url(Provider::Google, "id.apps.googleusercontent.com", "http://127.0.0.1:5000/", "chal", "st");
        assert!(u.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        let q = query(&u);
        assert_eq!(q["client_id"], "id.apps.googleusercontent.com");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5000/");
        assert_eq!(q["scope"], "openid email https://www.googleapis.com/auth/calendar");
        assert_eq!(q["code_challenge"], "chal");
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["access_type"], "offline");
        assert_eq!(q["prompt"], "consent");
        assert_eq!(q["state"], "st");
        assert_eq!(q["response_type"], "code");
    }

    #[test]
    fn outlook_auth_url() {
        let u = build_auth_url(Provider::Outlook, "abc", &Provider::Outlook.redirect_uri(6001), "c", "s");
        assert!(u.starts_with("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?"));
        let q = query(&u);
        assert_eq!(q["redirect_uri"], "http://localhost:6001");
        assert_eq!(q["scope"], "offline_access User.Read Calendars.ReadWrite");
        assert_eq!(q["response_mode"], "query");
        assert!(!q.contains_key("access_type"));
    }

    #[test]
    fn callback_parsing() {
        let req = "GET /?state=xyz&code=4%2F0Abc&scope=email HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(parse_callback(req, "xyz"), Callback::Code("4/0Abc".into()));
        assert_eq!(parse_callback(req, "other"), Callback::Ignore);
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1\r\n\r\n", "xyz"), Callback::Ignore);
        let denied = "GET /?error=access_denied&error_description=User+said+no&state=xyz HTTP/1.1\r\n\r\n";
        assert_eq!(parse_callback(denied, "xyz"), Callback::Error("access_denied: User said no".into()));
        assert_eq!(parse_callback("", "xyz"), Callback::Ignore);
    }

    #[test]
    fn host_allowlist() {
        assert!(Provider::Google.allows_host("www.googleapis.com"));
        assert!(!Provider::Google.allows_host("graph.microsoft.com"));
        assert!(!Provider::Google.allows_host("evil.example.com"));
        assert!(Provider::Outlook.allows_host("graph.microsoft.com"));
        assert!(!Provider::Outlook.allows_host("graph.microsoft.com.evil.example"));
    }

    #[test]
    fn chunks_round_trip() {
        let s = "é".repeat(1500); // 3000 bytes of 2-byte chars
        let parts = split_chunks(&s, 2000);
        assert_eq!(parts.len(), 2);
        assert!(parts.iter().all(|p| p.len() <= 2000));
        assert_eq!(parts.concat(), s);
        assert!(split_chunks("", 10).is_empty());
    }

    #[test]
    fn form_encoding() {
        assert_eq!(form_body(&[("a", "b c"), ("x", "1/2&3")]), "a=b+c&x=1%2F2%263");
    }

    #[test]
    fn token_errors_keep_transient_failures_retryable() {
        assert_eq!(token_error_code(400, Some("invalid_grant")), "reauth_required");
        assert_eq!(token_error_code(400, Some("interaction_required")), "reauth_required");
        assert_eq!(token_error_code(500, Some("server_error")), "server");
        assert_eq!(token_error_code(503, Some("temporarily_unavailable")), "server");
        assert_eq!(token_error_code(400, Some("temporarily_unavailable")), "server");
        assert_eq!(token_error_code(502, None), "server");
        assert_eq!(token_error_code(503, Some("weird")), "server");
        assert_eq!(token_error_code(429, None), "rate_limited");
        assert_eq!(token_error_code(400, Some("invalid_client")), "provider");
        assert_eq!(token_error_code(200, None), "provider");
    }

    #[test]
    fn provider_parse() {
        assert_eq!(Provider::parse("Google").unwrap(), Provider::Google);
        assert_eq!(Provider::parse("microsoft").unwrap(), Provider::Outlook);
        assert!(Provider::parse("yahoo").is_err());
    }
}
