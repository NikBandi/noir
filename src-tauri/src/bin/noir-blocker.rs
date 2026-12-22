//! `noir-blocker` — the only part of Noir that ever runs elevated.
//!
//!   noir-blocker install [SID]  (elevated — from the NSIS post-install hook or Settings)
//!       copies itself to `C:\Program Files\Noir Blocker\` (admin-only) and registers the scheduled task
//!       "Noir Blocker" (run level Highest, for the user SID from the process token) pointing at that copy.
//!       If SID is given it must match the elevated token's user (refuses over-the-shoulder elevation by a
//!       different admin account, which would register the task for the wrong user).
//!   noir-blocker uninstall      (elevated — NSIS pre-uninstall hook runs the Program Files copy)
//!       clears Noir's hosts block, deletes the task and the Program Files copy.
//!   noir-blocker apply          (what the task runs: on demand via `schtasks /Run`, at logon, on unlock and
//!       every 15 min) reads `%LOCALAPPDATA%\Noir\blocker\request.json` and rewrites ONLY the marker block in
//!       the hosts file.
//!   noir-blocker check          (unelevated — NSIS post-install) prints this user's SID; exit code 0 = the
//!       installed copy matches this binary and the task exists, 2 = install/update needed, 3 = this account
//!       is not an administrator (website blocking unavailable).
//!
//! The request file is user-writable, so it is treated as hostile: size-capped, opened without following
//! reparse points, parsed as plain JSON, every domain strictly validated (see hosts.rs), the block lifetime
//! capped (hosts::MAX_BLOCK_MS), nothing in it is ever executed or used as a path, and the helper never writes
//! anywhere the user controls. Status is derived by Noir from the (world-readable) hosts file.
//!
//! RESIDUAL RISK (no code-signing certificate is available): `install` and `uninstall` are elevated through UAC
//! from the per-user Noir install dir (`%LOCALAPPDATA%\Programs\Noir`), which the user — and any malware
//! running as the user — can write. Malware that replaces `noir-blocker.exe` there *before* the UAC prompt gets
//! its own code elevated (the prompt shows "Unknown publisher"); nothing inside this binary can prevent that.
//! What we do: lock the source image against writes/deletes while copying, check the locked file is the image
//! actually running, verify the Program Files copy's SHA-256, run uninstall from the Program Files copy, and
//! load DLLs only from System32. Signing the helper (and checking the signature before copying) is the fix.
//!
//! macOS (see blocker_mac.rs): the same binary is the root LaunchDaemon's program.
//!   noir-blocker apply UID REQUEST     (root, from launchd) rewrites the marker block of /etc/hosts from the
//!       request file baked into the daemon plist.
//!   noir-blocker install UID REQUEST   (root, from Noir's password prompt, run as the installed copy) writes
//!       and bootstraps the daemon plist.
//!   noir-blocker uninstall             (root) clears the hosts block, removes the daemon, its state and itself.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// On macOS the Windows install/check path is compiled but unused.
#![cfg_attr(target_os = "macos", allow(dead_code, unused_imports))]

#[path = "../hosts.rs"]
mod hosts;
#[path = "../winpaths.rs"]
mod winpaths;
#[path = "../blocker_mac.rs"]
mod blocker_mac;

use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Err(e) = mac::run(&args) {
        eprintln!("noir-blocker: {e}");
        std::process::exit(1);
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {
    harden_dll_search();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = args.first().cloned().unwrap_or_default();
    let res = match arg.as_str() {
        "install" => install(args.get(1).map(String::as_str)),
        "uninstall" => uninstall(),
        "apply" | "" => apply(),
        "check" => std::process::exit(check()),
        _ => Err(format!("unknown command {arg:?}")),
    };
    if let Err(e) = res {
        eprintln!("noir-blocker: {e}");
        std::process::exit(1);
    }
}

/// Only ever load DLLs from System32 (no app dir / CWD / PATH), on top of the /DEPENDENTLOADFLAG:0x800 link
/// flag (build.rs) that covers static imports resolved before `main`.
fn harden_dll_search() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::LibraryLoader::{SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32};
        SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    }
}

// ---------- apply ----------

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// Read `request.json` from `dir` without following reparse points. `None` on anything unexpected.
fn read_request(dir: &Path) -> Option<Vec<u8>> {
    // The directory chain under %LOCALAPPDATA% is user-controlled: refuse junctions/symlinks there.
    if winpaths::is_reparse_point(dir) || dir.parent().is_some_and(winpaths::is_reparse_point) {
        return None;
    }
    let f = open_request_file(&dir.join("request.json"))?;
    let mut buf = Vec::new();
    if f.take(hosts::MAX_REQUEST_BYTES as u64 + 1).read_to_end(&mut buf).is_err() || buf.len() > hosts::MAX_REQUEST_BYTES {
        return None;
    }
    Some(buf)
}

#[cfg(windows)]
fn open_request_file(path: &Path) -> Option<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, GetFileType, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT,
    };
    // Share everything so Noir's atomic rename of a new request never fails because we are reading.
    let f = std::fs::OpenOptions::new().read(true).share_mode(7).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path).ok()?;
    let h = f.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ty = unsafe { GetFileType(h) };
    if unsafe { GetFileInformationByHandle(h, &mut info) } == 0 {
        return None;
    }
    hosts::request_file_ok(info.dwFileAttributes, ty, info.nNumberOfLinks).then_some(f)
}
#[cfg(not(windows))]
fn open_request_file(path: &Path) -> Option<std::fs::File> {
    let m = std::fs::symlink_metadata(path).ok()?;
    if !m.is_file() {
        return None;
    }
    std::fs::File::open(path).ok()
}

/// When the helper first saw this exact request (tracked in its admin-only install dir), so the 4 h cap can't
/// be renewed by re-running the task. Falls back to `now` if the state can't be kept.
fn first_seen(state_dir: Option<&Path>, request_hash: &str, now: i64) -> i64 {
    let Some(dir) = state_dir.filter(|d| d.is_dir()) else { return now };
    let path = dir.join("state.json");
    if let Ok(b) = std::fs::read(&path) {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&b) {
            if v.get("hash").and_then(|h| h.as_str()) == Some(request_hash) {
                if let Some(t) = v.get("first_seen").and_then(|t| t.as_i64()) {
                    return t;
                }
            }
        }
    }
    let state = serde_json::json!({ "hash": request_hash, "first_seen": now }).to_string();
    #[cfg(target_os = "macos")]
    let _ = blocker_mac::os::replace_file(&path, state.as_bytes());
    #[cfg(not(target_os = "macos"))]
    let _ = std::fs::write(&path, state);
    now
}

/// Decide which domains should be blocked right now. Anything unexpected → block nothing (fail open, so a
/// broken or tampered request can never leave the machine stuck blocked).
fn desired_domains(request_dir: Option<&Path>, state_dir: Option<&Path>, now: i64) -> Vec<String> {
    let Some(buf) = request_dir.and_then(read_request) else { return vec![] };
    desired_from_request(&buf, state_dir, now)
}

/// `desired_domains` for request bytes already read safely.
fn desired_from_request(buf: &[u8], state_dir: Option<&Path>, now: i64) -> Vec<String> {
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf) else { return vec![] };
    if v.get("action").and_then(|a| a.as_str()) != Some("block") {
        return vec![];
    }
    let expires = v.get("expires_at").and_then(|e| e.as_i64()).unwrap_or(0);
    if expires <= now {
        return vec![];
    }
    let seen = first_seen(state_dir, &sha256_hex(buf), now);
    if hosts::effective_expiry(expires, seen, now) <= now {
        return vec![];
    }
    let Some(list) = v.get("domains").and_then(|d| d.as_array()) else { return vec![] };
    let raw: Vec<&str> = list.iter().filter_map(|x| x.as_str()).take(hosts::MAX_DOMAINS * 2).collect();
    hosts::sanitize_domains(&raw).0
}

const ATTR_READONLY: u32 = 0x1;

#[cfg(windows)]
fn get_attrs(p: &Path) -> Option<u32> {
    use std::os::windows::fs::MetadataExt;
    std::fs::metadata(p).ok().map(|m| m.file_attributes())
}
#[cfg(windows)]
fn set_attrs(p: &Path, attrs: u32) -> bool {
    use std::os::windows::ffi::OsStrExt;
    let w: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // FILE_ATTRIBUTE_NORMAL (0x80) is required when clearing everything.
    let attrs = if attrs == 0 { 0x80 } else { attrs };
    unsafe { windows_sys::Win32::Storage::FileSystem::SetFileAttributesW(w.as_ptr(), attrs) != 0 }
}
#[cfg(not(windows))]
fn get_attrs(_p: &Path) -> Option<u32> {
    None
}
#[cfg(not(windows))]
fn set_attrs(_p: &Path, _attrs: u32) -> bool {
    false
}

/// Atomically replace `path` with `bytes` (temp file in the same directory, then rename). A read-only target
/// (some users/tools mark the hosts file read-only) is made writable for the swap and its original attributes
/// are restored afterwards.
fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_file_name(format!("{}.noir-tmp", path.file_name().and_then(|n| n.to_str()).unwrap_or("file")));
    std::fs::write(&tmp, bytes).map_err(|e| format!("write temp: {e}"))?;
    let attrs = get_attrs(path);
    let cleared = matches!(attrs, Some(a) if a & ATTR_READONLY != 0) && set_attrs(path, attrs.unwrap() & !ATTR_READONLY);
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        if cleared {
            set_attrs(path, attrs.unwrap());
        }
        return Err(format!("replace {}: {e}", path.display()));
    }
    if let Some(a) = attrs {
        set_attrs(path, a);
    }
    Ok(())
}

fn write_hosts(domains: &[String]) -> Result<(), String> {
    let path = winpaths::hosts_path();
    let original = std::fs::read(&path).map_err(|e| format!("read hosts: {e}"))?;
    let updated = hosts::rewrite(&original, domains)?;
    if updated == original {
        return Ok(());
    }
    replace_file(&path, &updated)?;
    let _ = winpaths::run_hidden(&winpaths::system_dir().join("ipconfig.exe"), &["/flushdns"]);
    Ok(())
}

fn apply() -> Result<(), String> {
    let state_dir = winpaths::helper_install_dir();
    let res = write_hosts(&desired_domains(winpaths::request_dir().as_deref(), state_dir.as_deref(), now_ms()));
    // Leave the outcome where Noir (unelevated, read-only) can show it. Only the admin-only dir, only if it exists.
    if let Some(dir) = state_dir.filter(|d| d.is_dir()) {
        let f = dir.join(winpaths::LAST_ERROR_FILE);
        match &res {
            Ok(()) => {
                let _ = std::fs::remove_file(f);
            }
            Err(e) => {
                let _ = std::fs::write(f, e.as_bytes());
            }
        }
    }
    res
}

// ---------- install / uninstall ----------

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn task_xml(exe: &Path, user_sid: &str) -> String {
    let exe = xml_escape(&exe.to_string_lossy());
    let user = xml_escape(user_sid);
    // On demand (schtasks /Run) + at logon + on unlock + every 15 minutes: expired blocks are dropped even if
    // Noir crashed or was quit mid-session and isn't reopened.
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Applies Noir focus-session website blocks to the hosts file.</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>{user}</UserId></LogonTrigger>
    <SessionStateChangeTrigger><Enabled>true</Enabled><StateChange>SessionUnlock</StateChange><UserId>{user}</UserId></SessionStateChangeTrigger>
    <TimeTrigger><Repetition><Interval>PT15M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2024-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>{user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>Queue</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <ExecutionTimeLimit>PT1M</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>"{exe}"</Command><Arguments>apply</Arguments></Exec></Actions>
</Task>
"#
    )
}

/// The helper binary is small; refuse anything absurd rather than buffer it.
const MAX_HELPER_BYTES: u64 = 64 * 1024 * 1024;

/// Open our own image file denying writers and deleters (FILE_SHARE_READ only) for the whole copy, so it
/// can't be swapped or modified between hashing and copying.
#[cfg(windows)]
fn open_locked(path: &Path) -> Result<std::fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).share_mode(1 /* FILE_SHARE_READ */).open(path).map_err(|e| format!("lock helper image: {e}"))
}
#[cfg(not(windows))]
fn open_locked(path: &Path) -> Result<std::fs::File, String> {
    std::fs::File::open(path).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn file_id(f: &std::fs::File) -> Option<(u32, u32, u32)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    (unsafe { GetFileInformationByHandle(f.as_raw_handle() as _, &mut info) } != 0)
        .then_some((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow))
}

/// Check that `locked` is the very file this process was loaded from (not a file renamed into its place after
/// launch): compare its file ID with that of the file backing our mapped image.
#[cfg(windows)]
fn verify_is_running_image(locked: &std::fs::File) -> Result<(), String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::ProcessStatus::K32GetMappedFileNameW;
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut buf = vec![0u16; 2048];
    let n = unsafe { K32GetMappedFileNameW(GetCurrentProcess(), GetModuleHandleW(std::ptr::null()) as _, buf.as_mut_ptr(), buf.len() as u32) }
        as usize;
    if n == 0 || n >= buf.len() {
        return Err("cannot resolve the running helper image".into());
    }
    let mapped = format!(r"\\?\GLOBALROOT{}", String::from_utf16_lossy(&buf[..n]));
    let image = std::fs::OpenOptions::new()
        .access_mode(0x80) // FILE_READ_ATTRIBUTES
        .share_mode(7)
        .open(&mapped)
        .map_err(|e| format!("open running image: {e}"))?;
    match (file_id(&image), file_id(locked)) {
        (Some(a), Some(b)) if a == b => Ok(()),
        _ => Err("the helper file changed after it was started; refusing to install it".into()),
    }
}
#[cfg(not(windows))]
fn verify_is_running_image(_locked: &std::fs::File) -> Result<(), String> {
    Ok(())
}

fn read_capped(f: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    f.take(MAX_HELPER_BYTES + 1).read_to_end(&mut bytes).map_err(|e| format!("read helper: {e}"))?;
    if bytes.len() as u64 > MAX_HELPER_BYTES {
        return Err("helper image is unexpectedly large".into());
    }
    Ok(bytes)
}

/// Copy the (already locked and hashed) helper bytes to `target` and verify the result by SHA-256.
fn install_copy(bytes: &[u8], target: &Path) -> Result<(), String> {
    let want = sha256_hex(bytes);
    let tmp = target.with_extension("exe.new");
    {
        let mut f = std::fs::File::create(&tmp).map_err(|e| format!("copy helper: {e}"))?;
        f.write_all(bytes).and_then(|_| f.sync_all()).map_err(|e| format!("copy helper: {e}"))?;
    }
    // The old copy may be running for a moment (the task's periodic `apply`); retry the swap briefly.
    let mut last = None;
    for _ in 0..10 {
        match std::fs::rename(&tmp, target) {
            Ok(()) => {
                last = None;
                break;
            }
            Err(e) => {
                last = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        }
    }
    if let Some(e) = last {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("replace installed helper: {e}"));
    }
    let got = sha256_hex(&read_capped(std::fs::File::open(target).map_err(|e| format!("verify helper: {e}"))?)?);
    if got != want {
        let _ = std::fs::remove_file(target);
        return Err("installed helper failed SHA-256 verification".into());
    }
    Ok(())
}

fn install(expected_sid: Option<&str>) -> Result<(), String> {
    let sid = winpaths::current_user_sid().ok_or("cannot read the current user's SID")?;
    if let Some(exp) = expected_sid {
        if !exp.eq_ignore_ascii_case(&sid) {
            return Err("Windows approved this with a different administrator account. Website blocking needs the Windows \
                        account you use Noir with to be an administrator."
                .into());
        }
    }
    let dir = winpaths::helper_install_dir().ok_or("cannot resolve Program Files")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e} (is this elevated?)", dir.display()))?;
    if winpaths::is_reparse_point(&dir) {
        return Err(format!("{} is a link; refusing to install there", dir.display()));
    }
    let target = dir.join(winpaths::HELPER_EXE);
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    if me != target {
        let locked = open_locked(&me)?;
        verify_is_running_image(&locked)?;
        let bytes = read_capped(&locked)?;
        install_copy(&bytes, &target)?;
        drop(locked); // held until the copy is verified
    }
    // schtasks wants UTF-16 for /XML.
    let xml_path = dir.join("task.xml");
    let xml = task_xml(&target, &sid);
    let mut bytes = vec![0xFF, 0xFE];
    for u in xml.encode_utf16() {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    std::fs::write(&xml_path, bytes).map_err(|e| format!("write task xml: {e}"))?;
    let xml_arg = xml_path.to_string_lossy().into_owned();
    let (ok, out) = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Create", "/TN", winpaths::TASK_NAME, "/XML", &xml_arg, "/F"]);
    let _ = std::fs::remove_file(&xml_path);
    if !ok {
        return Err(format!("schtasks /Create failed: {}", out.trim()));
    }
    Ok(())
}

#[cfg(windows)]
fn delete_on_reboot(p: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
    let w: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    unsafe { MoveFileExW(w.as_ptr(), std::ptr::null(), MOVEFILE_DELAY_UNTIL_REBOOT) };
}
#[cfg(not(windows))]
fn delete_on_reboot(_p: &Path) {}

fn uninstall() -> Result<(), String> {
    let hosts_res = write_hosts(&[]);
    let _ = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Delete", "/TN", winpaths::TASK_NAME, "/F"]);
    if let Some(dir) = winpaths::helper_install_dir().filter(|d| d.is_dir() && !winpaths::is_reparse_point(d)) {
        let me = std::env::current_exe().ok();
        let target = dir.join(winpaths::HELPER_EXE);
        if me.as_deref() == Some(target.as_path()) {
            // Running from the Program Files copy (normal case): remove everything else now, and the running
            // exe plus the then-empty folder at the next reboot (a running image can't be deleted).
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for e in rd.flatten() {
                    if e.path() != target {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
            delete_on_reboot(&target);
            delete_on_reboot(&dir);
        } else {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
    hosts_res
}

// ---------- check (unelevated, for the installer) ----------

fn file_sha256(p: &Path) -> Option<String> {
    std::fs::File::open(p).ok().and_then(|f| read_capped(f).ok()).map(|b| sha256_hex(&b))
}

fn check() -> i32 {
    let sid = winpaths::current_user_sid().unwrap_or_default();
    print!("{sid}");
    let _ = std::io::stdout().flush();
    if !winpaths::is_admin_capable() {
        return 3;
    }
    let installed: Option<PathBuf> = winpaths::helper_install_dir().map(|d| d.join(winpaths::HELPER_EXE));
    let mine = std::env::current_exe().ok().and_then(|p| file_sha256(&p));
    let theirs = installed.as_deref().and_then(file_sha256);
    let task = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Query", "/TN", winpaths::TASK_NAME]).0;
    if task && mine.is_some() && mine == theirs { 0 } else { 2 }
}

// ---------- macOS ----------

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::blocker_mac::{self as m, os};

    pub fn run(args: &[String]) -> Result<(), String> {
        if !os::is_root() {
            return Err("must run as root".into());
        }
        match args.first().map(String::as_str) {
            Some("apply") => apply(args),
            Some("install") => install(args),
            Some("uninstall") => uninstall(),
            other => Err(format!("unknown command {other:?}")),
        }
    }

    /// `UID REQUEST` as baked into the plist / install script, validated again here.
    fn target(args: &[String]) -> Result<(u32, String), String> {
        let uid: u32 = args.get(1).and_then(|u| u.parse().ok()).filter(|u| *u != 0).ok_or("invalid uid")?;
        let req = args.get(2).filter(|r| m::valid_request_path(r)).ok_or("invalid request path")?;
        Ok((uid, req.clone()))
    }

    fn state_dir() -> Option<&'static Path> {
        os::state_dir()
    }

    fn write_hosts(domains: &[String]) -> Result<(), String> {
        let path = Path::new(m::HOSTS_PATH);
        let original = std::fs::read(path).map_err(|e| format!("read hosts: {e}"))?;
        let updated = hosts::rewrite(&original, domains)?;
        if updated == original {
            return Ok(());
        }
        os::replace_file(path, &updated)?;
        os::flush_dns();
        Ok(())
    }

    fn apply(args: &[String]) -> Result<(), String> {
        let (uid, req) = target(args)?;
        let state = state_dir();
        let domains = os::read_request(Path::new(&req), uid).map(|b| desired_from_request(&b, state, now_ms())).unwrap_or_default();
        let res = write_hosts(&m::sanitize_domains(&domains).0);
        if let Some(dir) = state {
            let f = dir.join(m::LAST_ERROR_FILE);
            match &res {
                Ok(()) => {
                    let _ = std::fs::remove_file(f);
                }
                Err(e) => {
                    let _ = os::replace_file(&f, e.as_bytes());
                }
            }
        }
        res
    }

    fn install(args: &[String]) -> Result<(), String> {
        use std::os::unix::fs::PermissionsExt;
        let (uid, req) = target(args)?;
        let me = std::env::current_exe().map_err(|e| e.to_string())?;
        if me != Path::new(m::INSTALLED_HELPER) {
            return Err(format!("install must run from {}", m::INSTALLED_HELPER));
        }
        std::fs::create_dir_all(m::STATE_DIR).map_err(|e| format!("create state dir: {e}"))?;
        let sd = std::fs::symlink_metadata(m::STATE_DIR).map_err(|e| e.to_string())?;
        if !sd.is_dir() {
            return Err(format!("{} is not a directory", m::STATE_DIR));
        }
        std::os::unix::fs::chown(m::STATE_DIR, Some(0), Some(0)).map_err(|e| format!("chown state dir: {e}"))?;
        std::fs::set_permissions(m::STATE_DIR, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        // A fresh install starts with fresh state.
        let _ = std::fs::remove_file(Path::new(m::STATE_DIR).join("state.json"));
        let plist = m::launchd_plist(uid, &req)?;
        let path = Path::new(m::PLIST_PATH);
        let _ = launchctl(&["bootout", &format!("system/{}", m::LABEL)]);
        // From here the old daemon is gone: on any failure, don't leave stale blocks nobody will lift.
        let res = (|| {
            os::replace_file(path, plist.as_bytes())?;
            std::os::unix::fs::chown(path, Some(0), Some(0)).map_err(|e| format!("chown plist: {e}"))?;
            let (ok, out) = launchctl(&["bootstrap", "system", m::PLIST_PATH]);
            if !ok {
                return Err(format!("launchctl bootstrap failed: {}", out.trim()));
            }
            Ok(())
        })();
        if res.is_err() {
            let _ = write_hosts(&[]);
        }
        res
    }

    /// Daemon first (so it can't re-apply a block), then the plist, then the hosts block, then state + helper.
    fn uninstall() -> Result<(), String> {
        let _ = launchctl(&["bootout", &format!("system/{}", m::LABEL)]);
        let _ = std::fs::remove_file(m::PLIST_PATH);
        let hosts_res = write_hosts(&[]);
        if state_dir().is_some() {
            let _ = std::fs::remove_dir_all(m::STATE_DIR);
        }
        let _ = std::fs::remove_file(m::INSTALLED_HELPER);
        hosts_res
    }

    fn launchctl(args: &[&str]) -> (bool, String) {
        match std::process::Command::new("/bin/launchctl").args(args).output() {
            Ok(o) => (o.status.success(), format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
            Err(e) => (false, e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("noir-blocker-test-{tag}-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn task_xml_uses_sid_and_has_safety_triggers() {
        let x = task_xml(Path::new(r"C:\Program Files\Noir Blocker\noir-blocker.exe"), "S-1-5-21-1&2");
        assert!(x.contains(r#"<Command>"C:\Program Files\Noir Blocker\noir-blocker.exe"</Command>"#));
        assert!(x.contains("<UserId>S-1-5-21-1&amp;2</UserId>"));
        assert!(x.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(x.contains("<Arguments>apply</Arguments>"));
        assert!(x.contains("<Interval>PT15M</Interval>"));
        assert!(x.contains("<StateChange>SessionUnlock</StateChange>"));
        assert!(x.contains("<LogonTrigger>"));
    }

    fn write_req(dir: &Path, v: serde_json::Value) {
        std::fs::write(dir.join("request.json"), v.to_string()).unwrap();
    }

    #[test]
    fn request_expiry_is_capped_and_not_renewable() {
        let req = temp_dir("req");
        let state = temp_dir("state");
        let now = now_ms();
        write_req(&req, serde_json::json!({ "version": 1, "action": "block", "domains": ["a.com", "login.live.com"], "expires_at": i64::MAX }));
        // Protected domains are dropped; far-future expiry is honoured only up to the cap.
        assert_eq!(desired_domains(Some(&req), Some(&state), now), vec!["a.com".to_string()]);
        // Same request, later than first_seen + 4 h: nothing blocked any more.
        assert!(desired_domains(Some(&req), Some(&state), now + hosts::MAX_BLOCK_MS + 1).is_empty());
        // Without state the cap is still relative to now.
        assert_eq!(desired_domains(Some(&req), None, now).len(), 1);
        // Expired / unblock / garbage → nothing.
        write_req(&req, serde_json::json!({ "action": "block", "domains": ["a.com"], "expires_at": now - 1 }));
        assert!(desired_domains(Some(&req), Some(&state), now).is_empty());
        write_req(&req, serde_json::json!({ "action": "unblock" }));
        assert!(desired_domains(Some(&req), Some(&state), now).is_empty());
        std::fs::write(req.join("request.json"), b"not json").unwrap();
        assert!(desired_domains(Some(&req), Some(&state), now).is_empty());
        let _ = std::fs::remove_dir_all(&req);
        let _ = std::fs::remove_dir_all(&state);
    }

    #[cfg(windows)]
    #[test]
    fn request_behind_junction_is_rejected() {
        let base = temp_dir("junc");
        let real = base.join("real");
        std::fs::create_dir_all(&real).unwrap();
        write_req(&real, serde_json::json!({ "action": "block", "domains": ["a.com"], "expires_at": i64::MAX }));
        assert!(read_request(&real).is_some(), "plain file is readable");
        let link = base.join("link");
        let ok = std::process::Command::new(winpaths::system_dir().join("cmd.exe"))
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&real)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if ok {
            assert!(winpaths::is_reparse_point(&link));
            assert!(read_request(&link).is_none(), "junctioned request dir must be refused");
            let _ = std::fs::remove_dir(&link);
        }
        // A hard link to the request file is refused too.
        let hl = base.join("hl");
        std::fs::create_dir_all(&hl).unwrap();
        if std::fs::hard_link(real.join("request.json"), hl.join("request.json")).is_ok() {
            assert!(read_request(&hl).is_none(), "hard-linked request must be refused");
            assert!(read_request(&real).is_none(), "…from either name");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn replace_file_handles_read_only_target() {
        let d = temp_dir("ro");
        let p = d.join("hosts");
        std::fs::write(&p, b"old").unwrap();
        let mut perm = std::fs::metadata(&p).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(&p, perm).unwrap();
        replace_file(&p, b"new").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"new");
        assert!(std::fs::metadata(&p).unwrap().permissions().readonly(), "read-only restored");
        assert!(!d.join("hosts.noir-tmp").exists());
        let mut perm = std::fs::metadata(&p).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        std::fs::set_permissions(&p, perm).unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn locked_image_matches_running_image_and_blocks_writers() {
        let me = std::env::current_exe().unwrap();
        let locked = open_locked(&me).unwrap();
        verify_is_running_image(&locked).unwrap();
        // While locked, nobody can open it for writing or delete it.
        assert!(std::fs::OpenOptions::new().write(true).open(&me).is_err());
        // A different file is not the running image.
        let d = temp_dir("img");
        let other = d.join("x.exe");
        std::fs::write(&other, b"MZ").unwrap();
        assert!(verify_is_running_image(&open_locked(&other).unwrap()).is_err());
        drop(locked);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn install_copy_verifies() {
        let d = temp_dir("copy");
        let t = d.join("noir-blocker.exe");
        std::fs::write(&t, b"old").unwrap();
        install_copy(b"new helper bytes", &t).unwrap();
        assert_eq!(std::fs::read(&t).unwrap(), b"new helper bytes");
        assert!(!d.join("noir-blocker.exe.new").exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
