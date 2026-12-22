//! macOS side of the focus blocker, shared by Noir (`blocker.rs`, as `blocker::mac`) and the `noir-blocker`
//! helper (as `blocker_mac`). Everything above the `os` module is pure and unit-tested on every platform.
//!
//! * Sites: a root LaunchDaemon (`/Library/LaunchDaemons/com.noir.blocker.plist`) runs the root-owned copy of
//!   `noir-blocker` (`/Library/PrivilegedHelperTools/com.noir.blocker`) whenever the user's request file
//!   changes (WatchPaths) and every minute (StartInterval, so expiry holds even if Noir is closed). The request
//!   path and the owning uid are baked into the root-owned plist at install time; the daemon never trusts
//!   anything else. It rewrites only the marker block of `/etc/hosts` (via `hosts.rs`) and flushes DNS.
//! * Install: one `do shell script … with administrator privileges` (the macOS password prompt) copies the
//!   bundled helper to its root-owned home and runs that copy's `install`, which writes the plist and
//!   bootstraps the daemon. Uninstall runs the installed copy's `uninstall`.
//! * Apps: blocked by app name ("Discord") or executable name, matched against `ps` output; only processes of
//!   the current (non-root) user are ever signalled, and a hard denylist of system apps is never touched.
//!
//! RESIDUAL RISK (unsigned build): the install step copies the helper out of Noir.app, which the user (and any
//! malware running as the user) can write. Malware that swaps it before the user types their password gets
//! root; nothing here can prevent that. Signing the app and checking the helper's signature is the fix.
#![allow(dead_code)]

use super::hosts;
use std::path::{Path, PathBuf};

pub const LABEL: &str = "com.noir.blocker";
/// The helper as bundled in `Noir.app/Contents/MacOS`.
pub const BUNDLED_HELPER: &str = "noir-blocker";
pub const INSTALLED_HELPER: &str = "/Library/PrivilegedHelperTools/com.noir.blocker";
pub const PLIST_PATH: &str = "/Library/LaunchDaemons/com.noir.blocker.plist";
/// Root-owned (755) state: `state.json` (first-seen tracking) and the user-readable last-error file.
pub const STATE_DIR: &str = "/Library/Application Support/com.noir.blocker";
pub const LAST_ERROR_FILE: &str = "last-error.txt";
/// `/etc` is a symlink to `/private/etc`; use the real directory so temp + rename stays in one directory.
pub const HOSTS_PATH: &str = "/private/etc/hosts";
pub const START_INTERVAL_S: u32 = 60;
const APP_ID: &str = "com.noir.app";
const REQUEST_SUFFIX: &str = "/Library/Application Support/com.noir.app/blocker/request.json";

pub fn request_dir_for_home(home: &Path) -> PathBuf {
    home.join("Library").join("Application Support").join(APP_ID).join("blocker")
}

/// `~/Library/Application Support/com.noir.app/blocker` for the user Noir runs as.
pub fn request_dir() -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("HOME")?);
    home.is_absolute().then(|| request_dir_for_home(&home))
}

fn plain_path(p: &str) -> bool {
    p.starts_with('/')
        && p.len() <= 1024
        && !p.chars().any(|c| c.is_control())
        && !p.split('/').any(|c| c == "." || c == "..")
        && !p.contains("//")
}

/// The request path the daemon will watch: absolute, no `.`/`..`, no control characters, and exactly
/// `<home>/Library/Application Support/com.noir.app/blocker/request.json`.
pub fn valid_request_path(p: &str) -> bool {
    plain_path(p) && p.ends_with(REQUEST_SUFFIX) && p.len() > REQUEST_SUFFIX.len()
}

/// Whether an opened (never followed) request file is safe to read: a regular file owned by the uid baked into
/// the daemon, not hard-linked elsewhere, and not larger than the cap.
pub fn request_meta_ok(is_file: bool, owner: u32, want_uid: u32, links: u64, len: u64) -> bool {
    is_file && owner == want_uid && links == 1 && len <= hosts::MAX_REQUEST_BYTES as u64
}

/// The request folder must not be writable by group or others (Noir creates it 0700).
pub fn request_dir_mode_ok(mode: u32) -> bool {
    mode & 0o022 == 0
}

/// The daemon's state folder: root-owned, not writable by group or others.
pub fn state_dir_ok(is_dir: bool, owner: u32, mode: u32) -> bool {
    is_dir && owner == 0 && mode & 0o022 == 0
}

/// Lowercase 64-char hex SHA-256.
pub fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Apple infrastructure no request may sinkhole on macOS (software update, sign-in, certificate checks,
/// notarization/Gatekeeper lookups), on top of `hosts::PROTECTED_SUFFIXES`.
pub const APPLE_PROTECTED: &[&str] = &[
    "apple.com", "icloud.com", "apple-cloudkit.com", "mzstatic.com", "cdn-apple.com", "aaplimg.com", "apple-dns.net",
    "apple.news", "icloud-content.com", "me.com", "itunes.com", "apple.com.cn", "icloud.com.cn", "mac.com", "apple.co",
    "apple-mapkit.com", "apple-livephotoskit.com",
];

pub fn mac_allows_domain(d: &str) -> bool {
    !APPLE_PROTECTED.iter().any(|p| d == *p || d.ends_with(&format!(".{p}")))
}

/// `hosts::sanitize_domains` plus the Apple denylist.
pub fn sanitize_domains<S: AsRef<str>>(raw: &[S]) -> (Vec<String>, Vec<String>) {
    let (ok, mut bad) = hosts::sanitize_domains(raw);
    let mut keep = Vec::with_capacity(ok.len());
    for d in ok {
        if mac_allows_domain(&d) { keep.push(d) } else { bad.push(d) }
    }
    (keep, bad)
}

// ---------- install script / plist ----------

/// POSIX single-quote a shell word.
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// An AppleScript string literal.
pub fn applescript_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', r"\\").replace('"', "\\\""))
}

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// Shell commands (run as root) that copy the bundled helper to its root-owned home and let that copy finish
/// the install. Every path is validated and single-quoted.
/// The copy is made first (into the root-only folder, without the quarantine xattr) and its SHA-256 must
/// match `sha256`, which Noir computed when the user clicked Install; on mismatch nothing is installed.
pub fn install_script(bundled: &str, sha256: &str, uid: u32, request_path: &str) -> Result<String, String> {
    if !is_sha256_hex(sha256) {
        return Err("invalid helper checksum".into());
    }
    if !plain_path(bundled) {
        return Err("unexpected helper path".into());
    }
    if uid == 0 {
        return Err("refusing to install the blocker for root".into());
    }
    if !valid_request_path(request_path) {
        return Err("unexpected request path".into());
    }
    let (src, dst, tmp) = (sh_quote(bundled), sh_quote(INSTALLED_HELPER), sh_quote(&format!("{INSTALLED_HELPER}.new")));
    Ok(format!(
        "/bin/mkdir -p /Library/PrivilegedHelperTools && /bin/rm -f {tmp} && /bin/cp -X {src} {tmp} && \
         {{ [ \"$(/usr/bin/shasum -a 256 {tmp} | /usr/bin/cut -d ' ' -f 1)\" = {sha256} ] || \
         {{ /bin/rm -f {tmp}; echo 'helper checksum mismatch' >&2; exit 1; }}; }} && \
         /usr/sbin/chown root:wheel {tmp} && /bin/chmod 755 {tmp} && /bin/mv -f {tmp} {dst} && \
         {dst} install {uid} {req}",
        req = sh_quote(request_path)
    ))
}

/// Shell commands (run as root) that remove the daemon, the helper and Noir's hosts block.
pub fn uninstall_script() -> String {
    let dst = sh_quote(INSTALLED_HELPER);
    format!(
        "if [ -x {dst} ]; then {dst} uninstall; else /bin/launchctl bootout system/{LABEL} 2>/dev/null; /bin/rm -f {plist}; \
         /usr/bin/sed -i '' {sed} {hosts}; /usr/bin/dscacheutil -flushcache; /usr/bin/killall -HUP mDNSResponder; fi",
        plist = sh_quote(PLIST_PATH),
        sed = sh_quote(&format!("/^{}/,/^{}/d", hosts::BEGIN, hosts::END)),
        hosts = sh_quote(HOSTS_PATH)
    )
}

/// The AppleScript `osascript -e` runs: the system password prompt, then `shell` as root.
pub fn osascript_source(shell: &str, prompt: &str) -> String {
    format!("do shell script {} with prompt {} with administrator privileges", applescript_string(shell), applescript_string(prompt))
}

/// The LaunchDaemon: runs `apply <uid> <request>` when the request (or its folder) changes, at load, and every
/// `START_INTERVAL_S` seconds.
pub fn launchd_plist(uid: u32, request_path: &str) -> Result<String, String> {
    if !valid_request_path(request_path) || uid == 0 {
        return Err("invalid daemon parameters".into());
    }
    let req = xml_escape(request_path);
    let dir = xml_escape(request_path.strip_suffix("/request.json").unwrap_or(request_path));
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{INSTALLED_HELPER}</string>
		<string>apply</string>
		<string>{uid}</string>
		<string>{req}</string>
	</array>
	<key>WatchPaths</key>
	<array>
		<string>{req}</string>
		<string>{dir}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>StartInterval</key>
	<integer>{START_INTERVAL_S}</integer>
	<key>ThrottleInterval</key>
	<integer>5</integer>
	<key>ProcessType</key>
	<string>Background</string>
</dict>
</plist>
"#
    ))
}

/// A daemon plist exists but was installed for a different account's request file.
pub fn installed_for_other(plist: &str, uid: u32, request_path: &str) -> bool {
    plist.contains(&format!("<string>{LABEL}</string>")) && !plist_is_for(plist, uid, request_path)
}

/// Whether the installed plist is the one for this user's request file.
pub fn plist_is_for(plist: &str, uid: u32, request_path: &str) -> bool {
    plist.contains(&format!("<string>{uid}</string>")) && plist.contains(&format!("<string>{}</string>", xml_escape(request_path)))
}

// ---------- apps ----------

/// Apps Noir must never terminate on macOS (lowercase app / executable names).
pub const PROTECTED_APPS: &[&str] = &[
    "finder", "dock", "loginwindow", "windowserver", "systemuiserver", "launchd", "kernel_task", "controlcenter",
    "notificationcenter", "spotlight", "securityagent", "coreservicesuiagent", "universalaccessd", "usernoted",
    "activity monitor", "system settings", "system preferences", "terminal", "iterm2", "iterm", "osascript",
    "installer", "software update", "screensaverengine", "loginitemregistrator", "authorizationhost",
    "noir", "noir-blocker", "com.noir.blocker", "cfprefsd", "mds", "mdworker", "coreaudiod", "airplayuiagent",
    "textinputmenuagent", "wallpaperagent", "talagent", "sharingd", "keychain access", "passwords",
];

pub fn is_protected_app(name: &str) -> bool {
    PROTECTED_APPS.contains(&name)
}

/// Normalise a user-entered app to a lowercase app / executable name ("Discord", "Discord.app",
/// "/Applications/Discord.app", "discord.exe" → "discord"), or reject it.
pub fn normalize_app(raw: &str) -> Option<String> {
    let t = raw.trim().trim_end_matches('/').to_lowercase();
    let base = t.rsplit(['/', '\\']).next().unwrap_or(&t);
    let name = base.strip_suffix(".app").or_else(|| base.strip_suffix(".exe")).unwrap_or(base).trim();
    if name.is_empty() || name.len() > 64 || !name.is_ascii() {
        return None;
    }
    if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b" ._-+()".contains(&b)) || name.bytes().all(|b| b == b'.') {
        return None;
    }
    if is_protected_app(name) {
        return None;
    }
    Some(name.to_string())
}

/// Names a running executable answers to: its file name and the outermost `.app` bundle it lives in, so
/// "Discord" also catches `Discord.app/Contents/Frameworks/Discord Helper.app/…/Discord Helper`.
pub fn process_names(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(app) = path.split('/').find_map(|c| c.strip_suffix(".app")) {
        if !app.is_empty() {
            out.push(app.to_lowercase());
        }
    }
    if let Some(exe) = path.rsplit('/').next().filter(|e| !e.is_empty()) {
        let exe = exe.to_lowercase();
        if !out.contains(&exe) {
            out.push(exe);
        }
    }
    out
}

/// The blocklist name `path` matches, unless any name it answers to is protected.
pub fn blocked_name(path: &str, blocked: &std::collections::HashSet<String>) -> Option<String> {
    let names = process_names(path);
    if names.iter().any(|n| is_protected_app(n)) {
        return None;
    }
    names.into_iter().find(|n| blocked.contains(n))
}

/// The app name shown in the running-apps picker: the outermost `.app` bundle, for apps only.
pub fn picker_name(path: &str) -> Option<String> {
    let app = path.split('/').find_map(|c| c.strip_suffix(".app"))?.to_lowercase();
    normalize_app(&app).filter(|n| *n == app)
}

#[derive(Debug, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub uid: u32,
    pub path: String,
}

/// Parse `ps -axww -o pid=,uid=,comm=` output (the command path may contain spaces).
pub fn parse_ps(out: &str) -> Vec<Proc> {
    out.lines()
        .filter_map(|l| {
            let l = l.trim_start();
            let (pid, rest) = l.split_once(char::is_whitespace)?;
            let rest = rest.trim_start();
            let (uid, path) = rest.split_once(char::is_whitespace)?;
            let path = path.trim();
            if !path.starts_with('/') {
                return None;
            }
            Some(Proc { pid: pid.parse().ok()?, uid: uid.parse().ok()?, path: path.to_string() }).filter(|p| !p.path.is_empty())
        })
        .collect()
}

/// Whether Noir may signal this process at all: never pid 0/1, never root, only the current user's.
pub fn may_signal(p: &Proc, my_uid: u32, my_pid: u32) -> bool {
    p.pid > 1 && p.pid != my_pid && p.uid != 0 && p.uid == my_uid
}

// ---------- OS glue (macOS only) ----------

#[cfg(target_os = "macos")]
pub mod os {
    use super::*;
    use std::io::Read;

    unsafe extern "C" {
        fn getuid() -> u32;
        fn geteuid() -> u32;
        fn kill(pid: i32, sig: i32) -> i32;
    }
    const SIGTERM: i32 = 15;
    const O_NONBLOCK: i32 = 0x0004;
    const O_NOFOLLOW: i32 = 0x0100;

    pub fn current_uid() -> u32 {
        unsafe { getuid() }
    }
    pub fn is_root() -> bool {
        unsafe { geteuid() == 0 }
    }

    pub fn processes() -> Vec<Proc> {
        match std::process::Command::new("/bin/ps").args(["-axww", "-o", "pid=,uid=,comm="]).output() {
            Ok(o) if o.status.success() => parse_ps(&String::from_utf8_lossy(&o.stdout)),
            _ => vec![],
        }
    }

    /// SIGTERM `pid` only if it still runs `path` as this user (the pid came from an earlier snapshot).
    pub fn terminate(pid: u32, path: &str) -> bool {
        let me = current_uid();
        let still = processes().into_iter().any(|p| p.pid == pid && p.path == path && may_signal(&p, me, std::process::id()));
        still && i32::try_from(pid).is_ok_and(|pid| unsafe { kill(pid, SIGTERM) } == 0)
    }

    /// Read the request (daemon side, as root) without following a symlink at the last component, and only if
    /// the folders above it aren't symlinks either and the file belongs to `uid`.
    pub fn read_request(path: &Path, uid: u32) -> Option<Vec<u8>> {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        if !valid_request_path(path.to_str()?) {
            return None;
        }
        let dir = path.parent()?;
        for d in [Some(dir), dir.parent()].into_iter().flatten() {
            let m = std::fs::symlink_metadata(d).ok()?;
            if !m.is_dir() || m.uid() != uid {
                return None;
            }
        }
        if !request_dir_mode_ok(std::fs::symlink_metadata(dir).ok()?.mode()) {
            return None;
        }
        let f = std::fs::OpenOptions::new().read(true).custom_flags(O_NOFOLLOW | O_NONBLOCK).open(path).ok()?;
        let m = f.metadata().ok()?;
        if !request_meta_ok(m.is_file(), m.uid(), uid, m.nlink(), m.len()) {
            return None;
        }
        let mut buf = Vec::new();
        f.take(hosts::MAX_REQUEST_BYTES as u64 + 1).read_to_end(&mut buf).ok()?;
        (buf.len() <= hosts::MAX_REQUEST_BYTES).then_some(buf)
    }

    /// Atomically replace `path` (temp in the same directory, mode 644, then rename).
    pub fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let tmp = path.with_file_name(format!("{}.noir-tmp", path.file_name().and_then(|n| n.to_str()).unwrap_or("file")));
        let _ = std::fs::remove_file(&tmp);
        let res = (|| {
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o644).custom_flags(O_NOFOLLOW).open(&tmp)?;
            f.write_all(bytes)?;
            f.set_permissions(std::fs::Permissions::from_mode(0o644))?;
            f.sync_all()?;
            std::fs::rename(&tmp, path)
        })();
        if let Err(e) = res {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("replace {}: {e}", path.display()));
        }
        Ok(())
    }

    /// The root-owned state folder, if it exists and is safe (not a link, root-owned, not group/world-writable).
    pub fn state_dir() -> Option<&'static Path> {
        use std::os::unix::fs::MetadataExt;
        let d = Path::new(STATE_DIR);
        let m = std::fs::symlink_metadata(d).ok()?;
        state_dir_ok(m.is_dir(), m.uid(), m.mode()).then_some(d)
    }

    /// Create (or tighten) the request folder as 0700, owned by this user.
    pub fn ensure_request_dir(dir: &Path) -> std::io::Result<()> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
    }

    pub fn flush_dns() {
        let _ = std::process::Command::new("/usr/bin/dscacheutil").arg("-flushcache").output();
        let _ = std::process::Command::new("/usr/bin/killall").args(["-HUP", "mDNSResponder"]).output();
    }

    /// Run AppleScript; `Err` carries a user-facing message ("declined" for a cancelled password prompt).
    pub fn run_osascript(source: &str) -> Result<(), String> {
        let o = std::process::Command::new("/usr/bin/osascript").arg("-e").arg(source).output().map_err(|e| e.to_string())?;
        if o.status.success() {
            return Ok(());
        }
        let err = String::from_utf8_lossy(&o.stderr);
        if err.contains("-128") {
            return Err("Administrator approval was declined.".into());
        }
        Err(format!("The blocker helper failed: {}", err.trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const REQ: &str = "/Users/ana/Library/Application Support/com.noir.app/blocker/request.json";

    #[test]
    fn request_paths() {
        assert!(valid_request_path(REQ));
        assert_eq!(request_dir_for_home(Path::new("/Users/ana")).join("request.json").to_str().unwrap().replace('\\', "/"), REQ);
        for bad in [
            "Users/ana/Library/Application Support/com.noir.app/blocker/request.json",
            "/Library/Application Support/com.noir.app/blocker/request.json",
            "/Users/../etc/Library/Application Support/com.noir.app/blocker/request.json",
            "/Users/a\nb/Library/Application Support/com.noir.app/blocker/request.json",
            "/Users/ana/Library/Application Support/com.noir.app/blocker/request.json2",
            "//Users/ana/Library/Application Support/com.noir.app/blocker/request.json",
            "/etc/hosts",
        ] {
            assert!(!valid_request_path(bad), "should reject {bad:?}");
        }
    }

    #[test]
    fn request_meta() {
        assert!(request_meta_ok(true, 501, 501, 1, 100));
        assert!(!request_meta_ok(false, 501, 501, 1, 100), "not a regular file");
        assert!(!request_meta_ok(true, 0, 501, 1, 100), "owned by someone else");
        assert!(!request_meta_ok(true, 501, 501, 2, 100), "hard link");
        assert!(!request_meta_ok(true, 501, 501, 1, hosts::MAX_REQUEST_BYTES as u64 + 1), "too large");
    }

    #[test]
    fn folder_and_checksum_rules() {
        assert!(request_dir_mode_ok(0o40700));
        assert!(request_dir_mode_ok(0o40755));
        assert!(!request_dir_mode_ok(0o40775), "group-writable");
        assert!(!request_dir_mode_ok(0o40777), "world-writable");
        assert!(state_dir_ok(true, 0, 0o40755));
        assert!(!state_dir_ok(true, 501, 0o40755), "not root-owned");
        assert!(!state_dir_ok(true, 0, 0o40757), "world-writable");
        assert!(!state_dir_ok(false, 0, 0o40755), "not a dir");
        assert!(is_sha256_hex(&"0f".repeat(32)));
        assert!(!is_sha256_hex(&"0F".repeat(32)));
    }

    #[test]
    fn quoting() {
        assert_eq!(sh_quote("a b"), "'a b'");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(applescript_string(r#"say "hi" \ bye"#), r#""say \"hi\" \\ bye""#);
    }

    #[test]
    fn install_script_quotes_and_validates() {
        let h = "a".repeat(64);
        let s = install_script("/Applications/No'ir.app/Contents/MacOS/noir-blocker", &h, 501, REQ).unwrap();
        assert!(s.contains(r"/bin/cp -X '/Applications/No'\''ir.app/Contents/MacOS/noir-blocker' '/Library/PrivilegedHelperTools/com.noir.blocker.new'"));
        assert!(s.contains(&format!("/usr/bin/shasum -a 256 '/Library/PrivilegedHelperTools/com.noir.blocker.new' | /usr/bin/cut -d ' ' -f 1)\" = {h} ]")));
        // The checksum is verified on the copy before chown/chmod/mv make it the installed helper.
        assert!(s.find("shasum").unwrap() < s.find("/bin/mv").unwrap() && s.find("/bin/cp").unwrap() < s.find("shasum").unwrap());
        for bad in ["", "A".repeat(64).as_str(), "a".repeat(63).as_str(), "a; rm -rf /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] {
            assert!(install_script("/a/noir-blocker", bad, 501, REQ).is_err(), "{bad:?}");
        }
        assert!(s.contains("/usr/sbin/chown root:wheel"));
        assert!(s.contains("/bin/chmod 755"));
        assert!(s.ends_with(&format!("'/Library/PrivilegedHelperTools/com.noir.blocker' install 501 '{REQ}'")));
        assert!(install_script("relative/noir-blocker", &h, 501, REQ).is_err());
        assert!(install_script("/a/b\n/c", &h, 501, REQ).is_err());
        assert!(install_script("/a/noir-blocker", &h, 0, REQ).is_err());
        assert!(install_script("/a/noir-blocker", &h, 501, "/etc/hosts").is_err());
        // The AppleScript wrapper escapes the shell text as one string literal.
        let a = osascript_source(r#"echo "x" \"#, "Noir");
        assert_eq!(a, r#"do shell script "echo \"x\" \\" with prompt "Noir" with administrator privileges"#);
        let u = uninstall_script();
        assert!(u.contains("'/Library/PrivilegedHelperTools/com.noir.blocker' uninstall"));
        assert!(u.contains("/usr/bin/sed -i '' '/^# >>> noir-blocker/,/^# <<< noir-blocker/d' '/private/etc/hosts'"));
        // Fallback order: daemon gone and plist removed before the hosts block is stripped.
        assert!(u.find("bootout").unwrap() < u.find("rm -f").unwrap() && u.find("rm -f").unwrap() < u.find("sed").unwrap());
    }

    #[test]
    fn plist() {
        let p = launchd_plist(501, REQ).unwrap();
        assert!(p.contains("<string>com.noir.blocker</string>"));
        assert!(p.contains("<string>/Library/PrivilegedHelperTools/com.noir.blocker</string>\n\t\t<string>apply</string>\n\t\t<string>501</string>"));
        assert!(p.contains(&format!("<string>{REQ}</string>")));
        assert!(p.contains("<string>/Users/ana/Library/Application Support/com.noir.app/blocker</string>"));
        assert!(p.contains("<key>StartInterval</key>\n\t<integer>60</integer>"));
        assert!(p.contains("<key>ThrottleInterval</key>\n\t<integer>5</integer>"));
        assert!(plist_is_for(&p, 501, REQ));
        let other = "/Users/bo/Library/Application Support/com.noir.app/blocker/request.json";
        assert!(installed_for_other(&p, 502, other));
        assert!(!installed_for_other(&p, 501, REQ));
        assert!(!installed_for_other("", 501, REQ), "nothing installed");
        assert!(!plist_is_for(&p, 502, REQ));
        let amp = "/Users/a&b/Library/Application Support/com.noir.app/blocker/request.json";
        assert!(launchd_plist(501, amp).unwrap().contains("/Users/a&amp;b/"));
        assert!(launchd_plist(0, REQ).is_err());
        assert!(launchd_plist(501, "/tmp/x").is_err());
    }

    #[test]
    fn apple_domains_protected() {
        let (ok, bad) = sanitize_domains(&["youtube.com", "swscan.apple.com", "www.icloud.com", "notapple.com", "localhost",
            "itunes.com", "www.apple.com.cn", "icloud.com.cn", "mac.com", "apple.co", "cdn.apple-mapkit.com", "apple-livephotoskit.com"]);
        assert_eq!(ok, vec!["youtube.com".to_string(), "notapple.com".to_string()]);
        assert_eq!(bad.len(), 10);
    }

    #[test]
    fn app_names() {
        for (raw, want) in [
            ("Discord", "discord"), (" Slack ", "slack"), ("Discord.app", "discord"), ("/Applications/Discord.app/", "discord"),
            ("steam.exe", "steam"), ("Google Chrome", "google chrome"), ("Battle.net", "battle.net"),
        ] {
            assert_eq!(normalize_app(raw).as_deref(), Some(want), "{raw:?}");
        }
        for bad in ["Finder", "Dock", "loginwindow", "WindowServer", "SystemUIServer", "Noir", "Noir.app", "", ".app", "..", "a;b", "a\nb", "Ünïcode"] {
            assert!(normalize_app(bad).is_none(), "should reject {bad:?}");
        }
    }

    #[test]
    fn process_matching() {
        let set: HashSet<String> = ["discord".to_string(), "slack".to_string()].into();
        let helper = "/Applications/Discord.app/Contents/Frameworks/Discord Helper (Renderer).app/Contents/MacOS/Discord Helper (Renderer)";
        assert_eq!(process_names(helper), vec!["discord".to_string(), "discord helper (renderer)".to_string()]);
        assert_eq!(blocked_name(helper, &set).as_deref(), Some("discord"));
        assert_eq!(blocked_name("/Applications/Slack.app/Contents/MacOS/Slack", &set).as_deref(), Some("slack"));
        assert_eq!(blocked_name("/usr/local/bin/slack", &set).as_deref(), Some("slack"));
        assert!(blocked_name("/Applications/Safari.app/Contents/MacOS/Safari", &set).is_none());
        // Anything inside a protected bundle is never matched, even by executable name.
        let finder: HashSet<String> = ["finder".to_string()].into();
        assert!(blocked_name("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder", &finder).is_none());
        let noir: HashSet<String> = ["noir-blocker".to_string()].into();
        assert!(blocked_name("/Applications/Noir.app/Contents/MacOS/noir-blocker", &noir).is_none());
        assert_eq!(picker_name("/Applications/Slack.app/Contents/MacOS/Slack").as_deref(), Some("slack"));
        assert!(picker_name("/usr/sbin/cfprefsd").is_none());
        assert!(picker_name("/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock").is_none());
    }

    #[test]
    fn ps_parsing_and_signal_rules() {
        let out = "    1     0 /sbin/launchd\n  812   501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\nbad line\n 90 501 \n 91 501 Discord\n";
        let ps = parse_ps(out);
        assert_eq!(ps.len(), 2);
        assert_eq!(ps[1], Proc { pid: 812, uid: 501, path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".into() });
        assert!(!may_signal(&ps[0], 501, 7), "launchd / root");
        assert!(may_signal(&ps[1], 501, 7));
        assert!(!may_signal(&ps[1], 502, 7), "other user");
        assert!(!may_signal(&ps[1], 501, 812), "ourselves");
        assert!(!may_signal(&Proc { pid: 5, uid: 0, path: "/x".into() }, 0, 7), "root-owned, even if we are root");
    }
}
