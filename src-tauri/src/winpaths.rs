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

/// Written by the helper into its admin-only install dir; Noir reads it to show helper failures.
pub const LAST_ERROR_FILE: &str = "last-error.txt";

/// String SID ("S-1-5-21-…") of the user this process runs as, read from the process token (not from the
/// spoofable USERNAME/USERDOMAIN environment variables).
#[cfg(windows)]
pub fn current_user_sid() -> Option<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, LocalFree};
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut tok = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) == 0 {
            return None;
        }
        let mut buf = vec![0u64; 64]; // 512 bytes, 8-aligned: plenty for TOKEN_USER + SID
        let mut len = 0u32;
        let ok = GetTokenInformation(tok, TokenUser, buf.as_mut_ptr().cast(), (buf.len() * 8) as u32, &mut len);
        CloseHandle(tok);
        if ok == 0 {
            return None;
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut s: windows_sys::core::PWSTR = std::ptr::null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut s) == 0 || s.is_null() {
            return None;
        }
        let mut n = 0;
        while *s.add(n) != 0 {
            n += 1;
        }
        let out = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s as _);
        Some(out)
    }
}
#[cfg(not(windows))]
pub fn current_user_sid() -> Option<String> {
    None
}

/// Whether this account can run the helper task elevated: a UAC split-token admin (limited or elevated) or an
/// admin with UAC off. A standard user's "HighestAvailable" is just their normal token, which cannot edit the
/// hosts file, so installing the task for them would silently do nothing.
#[cfg(windows)]
pub fn is_admin_capable() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{
        CheckTokenMembership, CreateWellKnownSid, GetTokenInformation, TokenElevationType, WinBuiltinAdministratorsSid,
        TOKEN_ELEVATION_TYPE, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut tok = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) == 0 {
            return false;
        }
        let mut ty: TOKEN_ELEVATION_TYPE = 0;
        let mut len = 0u32;
        let ok = GetTokenInformation(tok, TokenElevationType, (&mut ty as *mut TOKEN_ELEVATION_TYPE).cast(), 4, &mut len);
        CloseHandle(tok);
        // TokenElevationTypeFull (2) / Limited (3) only exist for administrators under UAC.
        if ok != 0 && (ty == 2 || ty == 3) {
            return true;
        }
        // Default (1): UAC off or a standard user — check for an enabled Administrators group.
        let mut sid = [0u64; 12];
        let mut sid_len = (sid.len() * 8) as u32;
        if CreateWellKnownSid(WinBuiltinAdministratorsSid, std::ptr::null_mut(), sid.as_mut_ptr().cast(), &mut sid_len) == 0 {
            return false;
        }
        let mut member = 0;
        CheckTokenMembership(std::ptr::null_mut(), sid.as_mut_ptr().cast(), &mut member) != 0 && member != 0
    }
}
#[cfg(not(windows))]
pub fn is_admin_capable() -> bool {
    false
}

/// FILE_ATTRIBUTE_REPARSE_POINT.
pub const ATTR_REPARSE_POINT: u32 = 0x400;

/// True if `p` exists and is a symlink/junction/other reparse point (does not follow it).
#[cfg(windows)]
pub fn is_reparse_point(p: &std::path::Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    std::fs::symlink_metadata(p).map(|m| m.file_attributes() & ATTR_REPARSE_POINT != 0).unwrap_or(false)
}
#[cfg(not(windows))]
pub fn is_reparse_point(p: &std::path::Path) -> bool {
    std::fs::symlink_metadata(p).map(|m| m.file_type().is_symlink()).unwrap_or(false)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn token_queries_work() {
        let sid = current_user_sid().expect("sid");
        assert!(sid.starts_with("S-1-"), "{sid}");
        let _ = is_admin_capable(); // must not crash; value depends on the machine
    }
}
