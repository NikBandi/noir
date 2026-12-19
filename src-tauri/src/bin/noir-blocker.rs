//! `noir-blocker` — the only part of Noir that ever runs elevated.
//!
//!   noir-blocker install    (elevated, once — from the NSIS post-install hook or Settings)
//!       copies itself to `C:\Program Files\Noir Blocker\` (admin-only) and registers the on-demand
//!       scheduled task "Noir Blocker" (run level Highest, current user) pointing at that copy.
//!   noir-blocker uninstall  (elevated — NSIS pre-uninstall hook)
//!       clears Noir's hosts block, deletes the task and the Program Files copy.
//!   noir-blocker apply      (what the task runs; Noir triggers it with `schtasks /Run`, no UAC)
//!       reads `%LOCALAPPDATA%\Noir\blocker\request.json` and rewrites ONLY the marker block in the hosts file.
//!
//! The request file is user-writable, so it is treated as hostile: size-capped, parsed as plain JSON, every
//! domain strictly validated (see hosts.rs), nothing in it is ever executed or used as a path, and the helper
//! never writes anywhere the user controls. Status is derived by Noir from the (world-readable) hosts file.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "../hosts.rs"]
mod hosts;
#[path = "../winpaths.rs"]
mod winpaths;

use std::io::Read;
use std::path::Path;

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_default();
    let res = match arg.as_str() {
        "install" => install(),
        "uninstall" => uninstall(),
        "apply" | "" => apply(),
        _ => Err(format!("unknown command {arg:?}")),
    };
    if let Err(e) = res {
        eprintln!("noir-blocker: {e}");
        std::process::exit(1);
    }
}

// ---------- apply ----------

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Decide which domains should be blocked right now. Anything unexpected → block nothing (fail open, so a
/// broken or tampered request can never leave the machine stuck blocked).
fn desired_domains() -> Vec<String> {
    let Some(dir) = winpaths::request_dir() else { return vec![] };
    let Ok(f) = std::fs::File::open(dir.join("request.json")) else { return vec![] };
    let mut buf = Vec::new();
    if f.take(hosts::MAX_REQUEST_BYTES as u64 + 1).read_to_end(&mut buf).is_err() || buf.len() > hosts::MAX_REQUEST_BYTES {
        return vec![];
    }
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf) else { return vec![] };
    if v.get("action").and_then(|a| a.as_str()) != Some("block") {
        return vec![];
    }
    let expires = v.get("expires_at").and_then(|e| e.as_i64()).unwrap_or(0);
    if expires <= now_ms() {
        return vec![];
    }
    let Some(list) = v.get("domains").and_then(|d| d.as_array()) else { return vec![] };
    let raw: Vec<&str> = list.iter().filter_map(|x| x.as_str()).take(hosts::MAX_DOMAINS * 2).collect();
    hosts::sanitize_domains(&raw).0
}

fn write_hosts(domains: &[String]) -> Result<(), String> {
    let path = winpaths::hosts_path();
    let original = std::fs::read(&path).map_err(|e| format!("read hosts: {e}"))?;
    let updated = hosts::rewrite(&original, domains)?;
    if updated == original {
        return Ok(());
    }
    // Atomic replace: temp file in the same (admin-only) directory, then rename over the original.
    let tmp = path.with_file_name("hosts.noir-tmp");
    std::fs::write(&tmp, &updated).map_err(|e| format!("write temp: {e}"))?;
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("replace hosts: {e}"));
    }
    let _ = winpaths::run_hidden(&winpaths::system_dir().join("ipconfig.exe"), &["/flushdns"]);
    Ok(())
}

fn apply() -> Result<(), String> {
    write_hosts(&desired_domains())
}

// ---------- install / uninstall ----------

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn current_user() -> Result<String, String> {
    let user = std::env::var("USERNAME").map_err(|_| "USERNAME not set")?;
    Ok(match std::env::var("USERDOMAIN") {
        Ok(d) if !d.is_empty() => format!("{d}\\{user}"),
        _ => user,
    })
}

fn task_xml(exe: &Path, user: &str) -> String {
    let exe = xml_escape(&exe.to_string_lossy());
    let user = xml_escape(user);
    // On demand (schtasks /Run) + at logon (clears blocks left over from a crash once they expire).
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Applies Noir focus-session website blocks to the hosts file.</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{user}</UserId></LogonTrigger></Triggers>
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

fn install() -> Result<(), String> {
    let dir = winpaths::helper_install_dir().ok_or("cannot resolve Program Files")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e} (is this elevated?)", dir.display()))?;
    let target = dir.join(winpaths::HELPER_EXE);
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    if me != target {
        std::fs::copy(&me, &target).map_err(|e| format!("copy helper: {e}"))?;
    }
    // schtasks wants UTF-16 for /XML.
    let xml_path = dir.join("task.xml");
    let xml = task_xml(&target, &current_user()?);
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

fn uninstall() -> Result<(), String> {
    let hosts_res = write_hosts(&[]);
    let _ = winpaths::run_hidden(&winpaths::schtasks_exe(), &["/Delete", "/TN", winpaths::TASK_NAME, "/F"]);
    if let Some(dir) = winpaths::helper_install_dir() {
        let me = std::env::current_exe().ok();
        let target = dir.join(winpaths::HELPER_EXE);
        if me.as_deref() != Some(target.as_path()) {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
    hosts_res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_xml_escapes_and_points_at_program_files_copy() {
        let x = task_xml(Path::new(r"C:\Program Files\Noir Blocker\noir-blocker.exe"), "PC\\a&b");
        assert!(x.contains(r#"<Command>"C:\Program Files\Noir Blocker\noir-blocker.exe"</Command>"#));
        assert!(x.contains("<UserId>PC\\a&amp;b</UserId>"));
        assert!(x.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(x.contains("<Arguments>apply</Arguments>"));
    }
}
