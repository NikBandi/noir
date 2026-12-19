//! Focus-session blocker (SPEC §6), unprivileged side.
//!
//! * Sites: Noir writes `%LOCALAPPDATA%\Noir\blocker\request.json` and starts the "Noir Blocker" scheduled task
//!   (`schtasks /Run`, no UAC). The task runs the elevated `noir-blocker apply` from Program Files, which edits
//!   only its marker block in the hosts file. Noir reads the (world-readable) hosts file for status.
//! * Apps: a watcher thread in this (unelevated) process polls running processes every 2 s and terminates
//!   blocklisted executables, never anything on the hard denylist.
use crate::{hosts, winpaths};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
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
fn processes() -> Vec<(u32, String)> {
    vec![]
}

#[cfg(windows)]
fn terminate(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return false;
        }
        let ok = TerminateProcess(h, 1) != 0;
        CloseHandle(h);
        ok
    }
}
#[cfg(not(windows))]
fn terminate(_pid: u32) -> bool {
    false
}

#[derive(Clone, Serialize)]
struct Killed {
    exe: String,
}

fn watch_loop(app: AppHandle, apps: Arc<Mutex<HashSet<String>>>, stop: Arc<AtomicBool>) {
    let me = std::process::id();
    let mut last_notice: HashMap<String, Instant> = HashMap::new();
    while !stop.load(Ordering::SeqCst) {
        let set = apps.lock().map(|s| s.clone()).unwrap_or_default();
        if !set.is_empty() {
            for (pid, exe) in processes() {
                if pid == me || pid <= 4 || !set.contains(&exe) || is_protected(&exe) {
                    continue;
                }
                if terminate(pid) {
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

fn helper_installed() -> bool {
    let (ok, _) = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Query", "/TN", winpaths::TASK_NAME]);
    ok
}

fn bundled_helper() -> Option<std::path::PathBuf> {
    let p = std::env::current_exe().ok()?.parent()?.join(winpaths::HELPER_EXE);
    p.is_file().then_some(p)
}

fn active_sites() -> Vec<String> {
    std::fs::read(winpaths::hosts_path()).map(|b| hosts::active_domains(&b)).unwrap_or_default()
}

fn write_request(value: &serde_json::Value) -> Result<(), String> {
    let dir = winpaths::request_dir().ok_or("cannot resolve %LOCALAPPDATA%")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("request.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join("request.json")).map_err(|e| e.to_string())
}

fn run_task() -> Result<(), String> {
    let (ok, out) = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Run", "/TN", winpaths::TASK_NAME]);
    if ok { Ok(()) } else { Err(format!("could not start the blocker helper: {}", out.trim())) }
}

/// Wait (briefly) for the helper to make the hosts block match `want`.
async fn await_sites(want_any: bool) -> bool {
    for _ in 0..20 {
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
}

fn status(rejected: Vec<String>, warning: Option<String>) -> BlockerStatus {
    BlockerStatus {
        helper_installed: helper_installed(),
        helper_bundled: bundled_helper().is_some(),
        sites_active: active_sites(),
        apps_active: watched_apps(),
        rejected,
        warning,
    }
}

// ---------- commands ----------

#[tauri::command]
pub async fn blocker_status() -> BlockerStatus {
    status(vec![], None)
}

#[tauri::command]
pub async fn blocker_start(app: AppHandle, domains: Vec<String>, apps: Vec<String>, until: i64) -> Result<BlockerStatus, String> {
    let (sites, mut rejected) = hosts::sanitize_domains(&domains);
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
    stop_watcher();
    // Always leave an unblock request behind, so a later helper run (e.g. at logon) can't re-apply old blocks.
    let _ = write_request(&serde_json::json!({ "version": 1, "action": "unblock" }));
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
#[tauri::command]
pub async fn blocker_install_helper() -> Result<BlockerStatus, String> {
    let exe = bundled_helper().ok_or("The blocker helper isn't bundled with this build (dev build?).")?;
    tauri::async_runtime::spawn_blocking(move || run_elevated(&exe, "install"))
        .await
        .map_err(|e| e.to_string())??;
    let s = status(vec![], None);
    if !s.helper_installed {
        return Err("The helper ran but the scheduled task wasn't created.".into());
    }
    Ok(s)
}

#[cfg(windows)]
fn run_elevated(exe: &std::path::Path, args: &str) -> Result<(), String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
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
        if !info.hProcess.is_null() {
            WaitForSingleObject(info.hProcess, INFINITE);
            CloseHandle(info.hProcess);
        }
    }
    Ok(())
}
#[cfg(not(windows))]
fn run_elevated(_exe: &std::path::Path, _args: &str) -> Result<(), String> {
    Err("Only supported on Windows".into())
}

/// Unique, user-relevant running executable names for the app picker.
#[tauri::command]
pub async fn list_running_apps() -> Vec<String> {
    let mut v: Vec<String> = processes().into_iter().map(|(_, e)| e).filter(|e| e.ends_with(".exe") && !is_protected(e)).collect();
    v.sort();
    v.dedup();
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_names() {
        assert_eq!(normalize_app("Discord").as_deref(), Some("discord.exe"));
        assert_eq!(normalize_app(r"C:\Games\Steam\steam.exe").as_deref(), Some("steam.exe"));
        for bad in ["explorer.exe", "SVCHOST", "noir.exe", "msedgewebview2.exe", "", ".exe", "a;b.exe", "a\nb"] {
            assert!(normalize_app(bad).is_none(), "should reject {bad:?}");
        }
    }
}
