//! Focus-session blocker (SPEC §6), unprivileged side.
//!
//! * Sites: Noir writes `%LOCALAPPDATA%\Noir\blocker\request.json` and starts the "Noir Blocker" scheduled task
//!   (`schtasks /Run`, no UAC). The task runs the elevated `noir-blocker apply` from Program Files, which edits
//!   only its marker block in the hosts file. Noir reads the (world-readable) hosts file for status.
//! * Apps: a watcher thread in this (unelevated) process polls running processes every 2 s and terminates
//!   blocklisted executables, never anything on the hard denylist.
//! * macOS: same shape with a root LaunchDaemon instead of the scheduled task; see `blocker_mac.rs`.
// The Windows-only helpers (ToolHelp names, UAC, schtasks) are unused on macOS.
#![cfg_attr(target_os = "macos", allow(dead_code, unused_imports))]
use crate::{hosts, winpaths};
#[path = "blocker_mac.rs"]
pub(crate) mod mac;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
#[cfg(target_os = "macos")]
use sha2::Digest;
use tauri_plugin_notification::NotificationExt;

/// Processes Noir must never terminate, whatever the blocklist says.
const PROTECTED_EXES: &[&str] = &[
    "system", "system idle process", "registry", "memory compression", "secure system", "smss.exe", "csrss.exe",
    "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe", "lsaiso.exe", "svchost.exe", "explorer.exe",
    "dwm.exe", "fontdrvhost.exe", "sihost.exe", "taskhostw.exe", "ctfmon.exe", "conhost.exe", "runtimebroker.exe",
    "searchhost.exe", "searchindexer.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe",
    "textinputhost.exe", "securityhealthservice.exe", "securityhealthsystray.exe", "msmpeng.exe", "nissrv.exe",
    "mpdefendercoreservice.exe", "smartscreen.exe", "audiodg.exe", "spoolsv.exe", "wudfhost.exe", "dllhost.exe",
    "wmiprvse.exe", "taskmgr.exe", "lockapp.exe", "logonui.exe", "userinit.exe", "consent.exe",
    "applicationframehost.exe", "systemsettings.exe", "msedgewebview2.exe", "noir.exe", "noir-blocker.exe",
    "cmd.exe", "powershell.exe", "pwsh.exe", "windowsterminal.exe", "openconsole.exe", "trustedinstaller.exe",
    "tiworker.exe", "msiexec.exe", "werfault.exe",
];

const POLL: Duration = Duration::from_secs(2);

struct Watcher {
    apps: Arc<Mutex<HashSet<String>>>,
    stop: Option<Arc<AtomicBool>>,
}

fn watcher() -> &'static Mutex<Watcher> {
    static W: OnceLock<Mutex<Watcher>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(Watcher { apps: Arc::new(Mutex::new(HashSet::new())), stop: None }))
}

fn own_exe_name() -> Option<String> {
    std::env::current_exe().ok()?.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase())
}

fn is_protected(exe: &str) -> bool {
    PROTECTED_EXES.contains(&exe) || own_exe_name().as_deref() == Some(exe)
}

/// Normalise a user-entered app name to a bare lowercase `name.exe`, or reject it.
#[cfg(not(target_os = "macos"))]
pub fn normalize_app(raw: &str) -> Option<String> {
    let t = raw.trim().to_ascii_lowercase();
    let base = t.rsplit(['\\', '/']).next().unwrap_or(&t);
    let name = if base.ends_with(".exe") { base.to_string() } else { format!("{base}.exe") };
    let stem = &name[..name.len() - 4];
    if stem.is_empty() || name.len() > 64 {
        return None;
    }
    if !stem.bytes().all(|b| b.is_ascii_alphanumeric() || b" ._-+()".contains(&b)) {
        return None;
    }
    if is_protected(&name) {
        return None;
    }
    Some(name)
}
/// macOS: a lowercase app / executable name ("discord").
#[cfg(target_os = "macos")]
pub fn normalize_app(raw: &str) -> Option<String> {
    mac::normalize_app(raw)
}

// ---------- process enumeration / termination (Win32 ToolHelp) ----------

#[cfg(windows)]
fn processes() -> Vec<(u32, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e);
        while ok != 0 {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            out.push((e.th32ProcessID, String::from_utf16_lossy(&e.szExeFile[..len]).to_ascii_lowercase()));
            ok = Process32NextW(snap, &mut e);
        }
        CloseHandle(snap);
    }
    out
}
#[cfg(not(windows))]
#[allow(dead_code)]
fn processes() -> Vec<(u32, String)> {
    vec![]
}

/// Terminate `pid` only if it is still running `exe`: the PID came from an earlier snapshot and may have been
/// reused by another process since, so the image name is re-checked on the opened handle.
#[cfg(windows)]
fn terminate(pid: u32, exe: &str) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_TERMINATE,
    };
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let same = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0 && {
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            path.rsplit(['\\', '/']).next().is_some_and(|b| b.eq_ignore_ascii_case(exe))
        };
        let ok = same && !is_protected(exe) && TerminateProcess(h, 1) != 0;
        CloseHandle(h);
        ok
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
fn terminate(_pid: u32, _exe: &str) -> bool {
    false
}

/// Running processes to close: (pid, blocklist name, key `terminate` re-checks). Windows: the key is the exe name.
#[cfg(not(target_os = "macos"))]
fn targets(set: &HashSet<String>) -> Vec<(u32, String, String)> {
    let me = std::process::id();
    processes()
        .into_iter()
        .filter(|(pid, exe)| !(*pid == me || *pid <= 4 || !set.contains(exe) || is_protected(exe)))
        .map(|(pid, exe)| (pid, exe.clone(), exe))
        .collect()
}
/// macOS: matched by app bundle or executable name, only this user's processes; the key is the executable path.
#[cfg(target_os = "macos")]
fn targets(set: &HashSet<String>) -> Vec<(u32, String, String)> {
    let (uid, me) = (mac::os::current_uid(), std::process::id());
    mac::os::processes()
        .into_iter()
        .filter(|p| mac::may_signal(p, uid, me))
        .filter_map(|p| mac::blocked_name(&p.path, set).map(|n| (p.pid, n, p.path)))
        .collect()
}
#[cfg(target_os = "macos")]
fn terminate(pid: u32, path: &str) -> bool {
    mac::os::terminate(pid, path)
}

#[derive(Clone, Serialize)]
struct Killed {
    exe: String,
}

fn watch_loop(app: AppHandle, apps: Arc<Mutex<HashSet<String>>>, stop: Arc<AtomicBool>) {
    let mut last_notice: HashMap<String, Instant> = HashMap::new();
    while !stop.load(Ordering::SeqCst) {
        let set = apps.lock().map(|s| s.clone()).unwrap_or_default();
        if !set.is_empty() {
            for (pid, exe, key) in targets(&set) {
                if terminate(pid, &key) {
                    let fresh = last_notice.get(&exe).is_none_or(|t| t.elapsed() > Duration::from_secs(30));
                    if fresh {
                        last_notice.insert(exe.clone(), Instant::now());
                        let _ = app.emit("blocker-killed", Killed { exe: exe.clone() });
                        let _ = app
                            .notification()
                            .builder()
                            .title("Blocked during focus")
                            .body(format!("Noir closed {exe}."))
                            .show();
                    }
                }
            }
        }
        std::thread::sleep(POLL);
    }
}

fn start_watcher(app: &AppHandle, apps: HashSet<String>) {
    let mut w = watcher().lock().unwrap();
    *w.apps.lock().unwrap() = apps;
    if w.stop.is_none() {
        let stop = Arc::new(AtomicBool::new(false));
        w.stop = Some(stop.clone());
        let (app, set) = (app.clone(), w.apps.clone());
        std::thread::Builder::new()
            .name("noir-app-blocker".into())
            .spawn(move || watch_loop(app, set, stop))
            .ok();
    }
}

fn stop_watcher() {
    let mut w = watcher().lock().unwrap();
    w.apps.lock().unwrap().clear();
    if let Some(s) = w.stop.take() {
        s.store(true, Ordering::SeqCst);
    }
}

fn watched_apps() -> Vec<String> {
    let w = watcher().lock().unwrap();
    if w.stop.is_none() {
        return vec![];
    }
    let mut v: Vec<String> = w.apps.lock().unwrap().iter().cloned().collect();
    v.sort();
    v
}

// ---------- helper (sites) ----------

#[cfg(not(target_os = "macos"))]
fn helper_installed() -> bool {
    let (ok, _) = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Query", "/TN", winpaths::TASK_NAME]);
    ok
}
/// The daemon plist exists, is for this user's request file, and the root-owned helper is there.
#[cfg(target_os = "macos")]
fn helper_installed() -> bool {
    let req = mac::request_dir().map(|d| d.join("request.json"));
    let plist = std::fs::read_to_string(mac::PLIST_PATH).unwrap_or_default();
    std::path::Path::new(mac::INSTALLED_HELPER).is_file()
        && req.and_then(|r| r.to_str().map(|r| mac::plist_is_for(&plist, mac::os::current_uid(), r))).unwrap_or(false)
}

/// macOS: a daemon installed for another account's request file can't serve this one.
#[cfg(target_os = "macos")]
fn foreign_helper() -> Option<String> {
    let req = mac::request_dir()?.join("request.json");
    let plist = std::fs::read_to_string(mac::PLIST_PATH).ok()?;
    mac::installed_for_other(&plist, mac::os::current_uid(), req.to_str()?).then(|| {
        "Another account on this Mac installed the blocker helper. Remove it there (Settings → Blocklist), then install it here.".to_string()
    })
}

#[cfg(not(target_os = "macos"))]
fn foreign_helper() -> Option<String> {
    None
}

#[cfg(not(target_os = "macos"))]
const HELPER_FILE: &str = winpaths::HELPER_EXE;
#[cfg(target_os = "macos")]
const HELPER_FILE: &str = mac::BUNDLED_HELPER;

fn bundled_helper() -> Option<std::path::PathBuf> {
    let p = std::env::current_exe().ok()?.parent()?.join(HELPER_FILE);
    p.is_file().then_some(p)
}

#[cfg(not(target_os = "macos"))]
fn hosts_file() -> std::path::PathBuf {
    winpaths::hosts_path()
}
#[cfg(target_os = "macos")]
fn hosts_file() -> std::path::PathBuf {
    mac::HOSTS_PATH.into()
}

#[cfg(not(target_os = "macos"))]
fn request_dir() -> Option<std::path::PathBuf> {
    winpaths::request_dir()
}
#[cfg(target_os = "macos")]
fn request_dir() -> Option<std::path::PathBuf> {
    mac::request_dir()
}

#[cfg(not(target_os = "macos"))]
fn last_error_file() -> Option<std::path::PathBuf> {
    winpaths::helper_install_dir().map(|d| d.join(winpaths::LAST_ERROR_FILE))
}
#[cfg(target_os = "macos")]
fn last_error_file() -> Option<std::path::PathBuf> {
    Some(std::path::Path::new(mac::STATE_DIR).join(mac::LAST_ERROR_FILE))
}

#[cfg(not(target_os = "macos"))]
fn admin_capable() -> bool {
    winpaths::is_admin_capable()
}
/// macOS: the password prompt accepts any administrator's credentials, so every account can install.
#[cfg(target_os = "macos")]
fn admin_capable() -> bool {
    true
}

#[cfg(not(target_os = "macos"))]
fn sanitize_sites(domains: &[String]) -> (Vec<String>, Vec<String>) {
    hosts::sanitize_domains(domains)
}
#[cfg(target_os = "macos")]
fn sanitize_sites(domains: &[String]) -> (Vec<String>, Vec<String>) {
    mac::sanitize_domains(domains)
}

fn active_sites() -> Vec<String> {
    std::fs::read(hosts_file()).map(|b| hosts::active_domains(&b)).unwrap_or_default()
}

fn write_request(value: &serde_json::Value) -> Result<(), String> {
    let dir = request_dir().ok_or(REQUEST_DIR_ERR)?;
    ensure_request_dir(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("request.{}.{}.tmp", std::process::id(), uuid::Uuid::new_v4().simple()));
    let res = std::fs::write(&tmp, serde_json::to_vec(value).map_err(|e| e.to_string())?)
        .and_then(|_| std::fs::rename(&tmp, dir.join("request.json")))
        .map_err(|e| format!("could not write the blocker request: {e}"));
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

#[cfg(not(target_os = "macos"))]
fn ensure_request_dir(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}
/// macOS: 0700, which the root daemon insists on.
#[cfg(target_os = "macos")]
fn ensure_request_dir(dir: &std::path::Path) -> std::io::Result<()> {
    mac::os::ensure_request_dir(dir)
}

#[cfg(not(target_os = "macos"))]
const REQUEST_DIR_ERR: &str = "cannot resolve %LOCALAPPDATA%";
#[cfg(target_os = "macos")]
const REQUEST_DIR_ERR: &str = "cannot resolve your home folder";

/// A missing request means "unblock" to the helper, so deleting it is the fallback when it can't be rewritten.
fn remove_request() -> Result<(), String> {
    let dir = request_dir().ok_or(REQUEST_DIR_ERR)?;
    match std::fs::remove_file(dir.join("request.json")) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not clear the blocker request: {e}")),
    }
}

/// All blocker commands that change state run one at a time (start/stop/refresh/install can otherwise
/// interleave their request writes and helper runs).
fn command_lock() -> &'static tokio::sync::Mutex<()> {
    static L: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    L.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Problems Noir can see without privileges: a hosts file the helper will refuse to edit (e.g. unbalanced
/// markers) and the last error the helper recorded in its admin-only folder.
fn hosts_error() -> Option<String> {
    if let Some(e) = foreign_helper() {
        return Some(e);
    }
    let path = hosts_file();
    if let Ok(b) = std::fs::read(&path) {
        if let Err(e) = hosts::check(&b) {
            return Some(format!("Website blocking can't edit the hosts file ({e}). Fix or remove the noir-blocker lines in {}.", path.display()));
        }
    }
    let last = last_error_file()
        .and_then(|f| std::fs::read(f).ok())
        .map(|b| String::from_utf8_lossy(&b[..b.len().min(500)]).trim().to_string())
        .filter(|s| !s.is_empty());
    last.map(|e| format!("The blocker helper reported an error: {e}"))
}

#[cfg(not(target_os = "macos"))]
fn run_task() -> Result<(), String> {
    let (ok, out) = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Run", "/TN", winpaths::TASK_NAME]);
    if ok { Ok(()) } else { Err(format!("could not start the blocker helper: {}", out.trim())) }
}
/// macOS: the daemon's WatchPaths picks up the request file by itself.
#[cfg(target_os = "macos")]
fn run_task() -> Result<(), String> {
    Ok(())
}

/// Wait (briefly) for the helper to make the hosts block match `want`.
async fn await_sites(want_any: bool) -> bool {
    // launchd may take a few seconds to notice the request file on macOS.
    let tries = if cfg!(target_os = "macos") { 40 } else { 20 };
    for _ in 0..tries {
        if !active_sites().is_empty() == want_any {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockerStatus {
    helper_installed: bool,
    helper_bundled: bool,
    sites_active: Vec<String>,
    apps_active: Vec<String>,
    /// Domains/apps that were dropped as invalid or protected (start only).
    rejected: Vec<String>,
    /// Non-fatal problem to show the user (e.g. sites couldn't be blocked).
    warning: Option<String>,
    /// Persistent problem with the hosts file / helper (e.g. damaged markers), independent of this call.
    error: Option<String>,
    /// False for standard (non-admin) Windows accounts: the helper can't be installed for them.
    admin_capable: bool,
}

fn status(rejected: Vec<String>, warning: Option<String>) -> BlockerStatus {
    BlockerStatus {
        helper_installed: helper_installed(),
        helper_bundled: bundled_helper().is_some(),
        sites_active: active_sites(),
        apps_active: watched_apps(),
        rejected,
        warning,
        error: hosts_error(),
        admin_capable: admin_capable(),
    }
}

// ---------- commands ----------

#[tauri::command]
pub async fn blocker_status() -> BlockerStatus {
    status(vec![], None)
}

#[tauri::command]
pub async fn blocker_start(app: AppHandle, domains: Vec<String>, apps: Vec<String>, until: i64) -> Result<BlockerStatus, String> {
    let _guard = command_lock().lock().await;
    let (sites, mut rejected) = sanitize_sites(&domains);
    let mut app_set = HashSet::new();
    for a in &apps {
        match normalize_app(a) {
            Some(n) => {
                app_set.insert(n);
            }
            None => rejected.push(a.clone()),
        }
    }
    if app_set.is_empty() {
        stop_watcher();
    } else {
        start_watcher(&app, app_set);
    }

    let mut warning = None;
    if !sites.is_empty() || !active_sites().is_empty() {
        if helper_installed() {
            let req = if sites.is_empty() {
                serde_json::json!({ "version": 1, "action": "unblock" })
            } else {
                serde_json::json!({ "version": 1, "action": "block", "domains": sites, "expires_at": until })
            };
            write_request(&req)?;
            run_task()?;
            if !await_sites(!sites.is_empty()).await {
                warning = Some("The blocker helper didn't confirm in time — sites may not be blocked.".into());
            }
        } else if !sites.is_empty() {
            warning = Some("Website blocking needs the blocker helper. Install it in Settings → Blocklist.".into());
        }
    }
    Ok(status(rejected, warning))
}

#[tauri::command]
pub async fn blocker_stop() -> Result<BlockerStatus, String> {
    let _guard = command_lock().lock().await;
    stop_watcher();
    // Always leave an unblock request behind, so a later helper run (e.g. at logon) can't re-apply old blocks.
    // If it can't be written, delete the old request instead (missing = unblock); if even that fails, the old
    // block request could be re-applied later, so report it.
    if write_request(&serde_json::json!({ "version": 1, "action": "unblock" })).is_err() {
        remove_request()?;
    }
    let mut warning = None;
    if !active_sites().is_empty() {
        if helper_installed() {
            run_task()?;
            if !await_sites(false).await {
                warning = Some("The blocker helper didn't confirm in time — sites may still be blocked.".into());
            }
        } else {
            warning = Some("Leftover site blocks found but the blocker helper isn't installed.".into());
        }
    }
    Ok(status(vec![], warning))
}

/// One UAC prompt: run the bundled `noir-blocker.exe install` elevated and wait for it.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn blocker_install_helper() -> Result<BlockerStatus, String> {
    let _guard = command_lock().lock().await;
    let exe = bundled_helper().ok_or("The blocker helper isn't bundled with this build (dev build?).")?;
    if !winpaths::is_admin_capable() {
        return Err("Website blocking needs a Windows administrator account: the helper edits the system hosts file. \
                    Apps are still blocked on this account."
            .into());
    }
    // The helper refuses to register the task if the elevated token belongs to a different account.
    let sid = winpaths::current_user_sid().ok_or("Could not read your Windows account SID.")?;
    let args = format!("install {sid}");
    let ok = tauri::async_runtime::spawn_blocking(move || run_elevated(&exe, &args))
        .await
        .map_err(|e| e.to_string())??;
    let s = status(vec![], None);
    if !s.helper_installed {
        return Err(match ok {
            Some(code) if code != 0 => format!("The blocker helper failed to install (exit code {code})."),
            _ => "The helper ran but the scheduled task wasn't created.".into(),
        });
    }
    clear_declined_flag();
    Ok(s)
}

/// One macOS password prompt: copy the bundled helper to its root-owned home and bootstrap the daemon.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn blocker_install_helper() -> Result<BlockerStatus, String> {
    let _guard = command_lock().lock().await;
    let exe = bundled_helper().ok_or("The blocker helper isn't bundled with this build (dev build?).")?;
    let dir = mac::request_dir().ok_or(REQUEST_DIR_ERR)?;
    // The daemon watches this folder, so it must exist (0700) before launchd loads the job.
    ensure_request_dir(&dir).map_err(|e| e.to_string())?;
    let req = dir.join("request.json");
    // Pin the helper the user is installing now: the root script refuses a copy with any other hash.
    let bytes = std::fs::read(&exe).map_err(|e| format!("read helper: {e}"))?;
    let sha: String = sha2::Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let script = mac::install_script(
        exe.to_str().ok_or("unexpected helper path")?,
        &sha,
        mac::os::current_uid(),
        req.to_str().ok_or("unexpected home folder path")?,
    )?;
    let src = mac::osascript_source(&script, "Noir wants to install its website blocker helper, which edits /etc/hosts during focus sessions.");
    tauri::async_runtime::spawn_blocking(move || mac::os::run_osascript(&src)).await.map_err(|e| e.to_string())??;
    let s = status(vec![], None);
    if !s.helper_installed {
        return Err("The helper ran but the launch daemon wasn't installed.".into());
    }
    Ok(s)
}

/// macOS: remove the daemon, the helper and any site blocks (password prompt). Elsewhere uninstalling Noir does it.
#[tauri::command]
pub async fn blocker_uninstall_helper() -> Result<BlockerStatus, String> {
    let _guard = command_lock().lock().await;
    #[cfg(target_os = "macos")]
    {
        // Leave an unblock request behind first, so nothing can re-apply old blocks.
        if write_request(&serde_json::json!({ "version": 1, "action": "unblock" })).is_err() {
            remove_request()?;
        }
        let src = mac::osascript_source(&mac::uninstall_script(), "Noir wants to remove its website blocker helper.");
        tauri::async_runtime::spawn_blocking(move || mac::os::run_osascript(&src)).await.map_err(|e| e.to_string())??;
        Ok(status(vec![], None))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Uninstall Noir to remove the blocker helper.".into())
    }
}

/// The installer remembers a declined UAC prompt so passive auto-updates don't re-prompt; a successful install
/// from Settings clears it.
#[cfg(windows)]
fn clear_declined_flag() {
    use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, HKEY_CURRENT_USER};
    let w = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (key, val) = (w(r"Software\Noir"), w("BlockerHelperDeclined"));
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), val.as_ptr()) };
}
#[cfg(not(windows))]
fn clear_declined_flag() {}

/// Returns the elevated process's exit code when it could be read.
#[cfg(windows)]
fn run_elevated(exe: &std::path::Path, args: &str) -> Result<Option<u32>, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::Threading::GetExitCodeProcess;
    use windows_sys::Win32::System::Threading::{WaitForSingleObject, INFINITE};
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    let w = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file, params) = (w("runas"), w(&exe.to_string_lossy()), w(args));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = params.as_ptr();
    info.nShow = 0; // SW_HIDE
    unsafe {
        if ShellExecuteExW(&mut info) == 0 {
            return Err(if GetLastError() == 1223 { "Administrator approval was declined.".into() } else { "Could not start the installer.".into() });
        }
        let mut code = None;
        if !info.hProcess.is_null() {
            WaitForSingleObject(info.hProcess, INFINITE);
            let mut c = 0u32;
            if GetExitCodeProcess(info.hProcess, &mut c) != 0 {
                code = Some(c);
            }
            CloseHandle(info.hProcess);
        }
        Ok(code)
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
fn run_elevated(_exe: &std::path::Path, _args: &str) -> Result<Option<u32>, String> {
    Err("Only supported on Windows".into())
}

/// Unique, user-relevant running executable names for the app picker.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn list_running_apps() -> Vec<String> {
    let mut v: Vec<String> = processes().into_iter().map(|(_, e)| e).filter(|e| e.ends_with(".exe") && !is_protected(e)).collect();
    v.sort();
    v.dedup();
    v
}
/// macOS: this user's running `.app` bundles by name ("discord").
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn list_running_apps() -> Vec<String> {
    let (uid, me) = (mac::os::current_uid(), std::process::id());
    let mut v: Vec<String> =
        mac::os::processes().into_iter().filter(|p| mac::may_signal(p, uid, me)).filter_map(|p| mac::picker_name(&p.path)).collect();
    v.sort();
    v.dedup();
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn app_names() {
        assert_eq!(normalize_app("Discord").as_deref(), Some("discord.exe"));
        assert_eq!(normalize_app(r"C:\Games\Steam\steam.exe").as_deref(), Some("steam.exe"));
        for bad in ["explorer.exe", "SVCHOST", "noir.exe", "msedgewebview2.exe", "", ".exe", "a;b.exe", "a\nb"] {
            assert!(normalize_app(bad).is_none(), "should reject {bad:?}");
        }
    }
}
