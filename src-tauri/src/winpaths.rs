//! Trusted Windows paths, resolved through Win32 APIs rather than environment variables (which an
//! unprivileged process could tamper with before the elevated helper starts). Shared with `noir-blocker`.
#![allow(dead_code)]

use std::path::PathBuf;

pub const TASK_NAME: &str = "Noir Blocker";
pub const HELPER_EXE: &str = "noir-blocker.exe";

#[cfg(windows)]
pub fn system_dir() -> PathBuf {
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 260];
    let n = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        return PathBuf::from(r"C:\Windows\System32");
    }
    PathBuf::from(String::from_utf16_lossy(&buf[..n]))
}

#[cfg(not(windows))]
pub fn system_dir() -> PathBuf {
    PathBuf::from("/nonexistent/System32")
}

pub fn hosts_path() -> PathBuf {
    system_dir().join("drivers").join("etc").join("hosts")
}

pub fn schtasks_exe() -> PathBuf {
    system_dir().join("schtasks.exe")
}

#[cfg(windows)]
fn known_folder(id: &windows_sys::core::GUID) -> Option<PathBuf> {
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::SHGetKnownFolderPath;
    let mut p: windows_sys::core::PWSTR = std::ptr::null_mut();
    let hr = unsafe { SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut p) };
    if hr != 0 || p.is_null() {
        if !p.is_null() {
            unsafe { CoTaskMemFree(p as _) };
        }
        return None;
    }
    let mut len = 0;
    while unsafe { *p.add(len) } != 0 {
        len += 1;
    }
    let s = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, len) });
    unsafe { CoTaskMemFree(p as _) };
    Some(PathBuf::from(s))
}

/// `%LOCALAPPDATA%\Noir\blocker` for the current user: where Noir writes `request.json`.
#[cfg(windows)]
pub fn request_dir() -> Option<PathBuf> {
    known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_LocalAppData).map(|p| p.join("Noir").join("blocker"))
}
#[cfg(not(windows))]
pub fn request_dir() -> Option<PathBuf> {
    None
}

/// Admin-only install location for the helper the scheduled task runs (`C:\Program Files\Noir Blocker`).
/// The per-user Noir install dir is user-writable, so the task must never point there.
#[cfg(windows)]
pub fn helper_install_dir() -> Option<PathBuf> {
    known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_ProgramFiles).map(|p| p.join("Noir Blocker"))
}
#[cfg(not(windows))]
pub fn helper_install_dir() -> Option<PathBuf> {
    None
}

/// Run a console tool with no window flash; returns (success, combined output).
pub fn run_hidden(exe: &std::path::Path, args: &[&str]) -> (bool, String) {
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    match cmd.output() {
        Ok(o) => {
            let mut s = String::from_utf8_lossy(&o.stdout).into_owned();
            s.push_str(&String::from_utf8_lossy(&o.stderr));
            (o.status.success(), s)
        }
        Err(e) => (false, e.to_string()),
    }
}
