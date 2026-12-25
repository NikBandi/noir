//! Local backups of the SQLite database.
//!
//! A backup is a consistent snapshot made with `VACUUM INTO` on a separate connection while the
//! app keeps running. Files are named `noir-YYYY-MM-DD-HHMMSS-<reason>.db`; only files matching
//! that pattern are ever listed, pruned or restored. A restore is staged as `noir.db.restore`
//! next to the live database and swapped in by `apply_pending_restore` on the next start,
//! before the SQL plugin opens the file.
//!
//! Note images and videos live outside the database, as write-once files `<app data>/note-media/<uuid>.<ext>`.
//! Each backup copies the ones the backup folder lacks into `<backup folder>/note-media/` and stamps every live
//! file's copy with the backup time (its modified time). A copy older than the oldest kept backup belongs to no
//! kept backup, so it is removed. A restore copies back any media the live folder is missing.

use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, TimeZone};
use serde::Serialize;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// The live database's file name. tauri-plugin-sql resolves `sqlite:noir.db` against the app
/// config dir, so that is the directory every function here works in.
pub const DB_FILE: &str = "noir.db";
const RESTORE_FILE: &str = "noir.db.restore";
const BEFORE_RESTORE_FILE: &str = "noir.db.before-restore";
/// Written next to the staged restore: the backup's `created_ms`, for the result message.
const RESTORE_FROM_FILE: &str = "noir.db.restore-from";
/// Written by `apply_pending_restore`: "ok <created_ms>" or "failed: <reason>"; read once by the UI.
const RESTORE_RESULT_FILE: &str = "noir.db.restore-result";
/// Backups dated further ahead than this are ignored (planted or clock-skewed files).
const MAX_FUTURE: Duration = Duration::days(1);
/// Smaller files can't be a real backup (one SQLite page header alone is 100 bytes, a page 512+).
const MIN_BACKUP_BYTES: u64 = 512;
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const DEFAULT_DIR_NAME: &str = "Noir Backups";
const KEEP_DAILY: usize = 7;
const KEEP_WEEKLY: usize = 4;
const KEEP_PROTECTED_DAYS: i64 = 14;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    Daily,
    Manual,
    PreUpdate,
    PreRestore,
}

impl Reason {
    fn as_str(self) -> &'static str {
        match self {
            Reason::Daily => "daily",
            Reason::Manual => "manual",
            Reason::PreUpdate => "pre-update",
            Reason::PreRestore => "pre-restore",
        }
    }
    fn parse(s: &str) -> Option<Reason> {
        match s {
            "daily" => Some(Reason::Daily),
            "manual" => Some(Reason::Manual),
            "pre-update" => Some(Reason::PreUpdate),
            "pre-restore" => Some(Reason::PreRestore),
            _ => None,
        }
    }
    fn protected(self) -> bool {
        matches!(self, Reason::PreUpdate | Reason::PreRestore)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct BackupInfo {
    pub path: String,
    pub created_ms: i64,
    pub size: u64,
    pub reason: Reason,
}

// ---- names ----

pub fn backup_name(at: NaiveDateTime, reason: Reason) -> String {
    format!("noir-{}-{}.db", at.format("%Y-%m-%d-%H%M%S"), reason.as_str())
}

/// Parses a name made by `backup_name`. Anything else returns `None`, so it is never touched.
pub fn parse_backup_name(name: &str) -> Option<(NaiveDateTime, Reason)> {
    let rest = name.strip_prefix("noir-")?.strip_suffix(".db")?;
    // "YYYY-MM-DD-HHMMSS" is 17 bytes, then "-" and the reason.
    if rest.len() < 19 || !rest.is_char_boundary(17) || rest.as_bytes()[17] != b'-' {
        return None;
    }
    let (stamp, reason) = (&rest[..17], &rest[18..]);
    if !stamp.bytes().enumerate().all(|(i, b)| if matches!(i, 4 | 7 | 10) { b == b'-' } else { b.is_ascii_digit() }) {
        return None;
    }
    let at = NaiveDateTime::parse_from_str(stamp, "%Y-%m-%d-%H%M%S").ok()?;
    Some((at, Reason::parse(reason)?))
}

// ---- retention ----

/// Given every backup (name, time, reason), returns the names to delete: keep the newest backup
/// of each of the newest 7 days, then the newest of each of the next 4 ISO weeks, and every
/// pre-update / pre-restore backup from the last 14 days.
/// Backups dated more than a day ahead are never counted and never deleted; `keep_name` (the
/// backup just made) is never deleted.
pub fn retention_to_delete(items: &[(String, NaiveDateTime, Reason)], now: NaiveDateTime, keep_name: Option<&str>) -> Vec<String> {
    let mut sorted: Vec<&(String, NaiveDateTime, Reason)> = items.iter().filter(|it| it.1 <= now + MAX_FUTURE).collect();
    sorted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    let mut keep: HashSet<&str> = HashSet::new();
    let mut days: Vec<NaiveDate> = Vec::new();
    for it in &sorted {
        let d = it.1.date();
        if days.len() < KEEP_DAILY && !days.contains(&d) {
            days.push(d);
            keep.insert(&it.0);
        }
    }
    let mut weeks: Vec<(i32, u32)> = Vec::new();
    for it in &sorted {
        let d = it.1.date();
        if days.contains(&d) {
            continue;
        }
        let w = (d.iso_week().year(), d.iso_week().week());
        if weeks.len() < KEEP_WEEKLY && !weeks.contains(&w) {
            weeks.push(w);
            keep.insert(&it.0);
        }
    }
    for it in &sorted {
        if it.2.protected() && now - it.1 <= Duration::days(KEEP_PROTECTED_DAYS) {
            keep.insert(&it.0);
        }
    }
    if let Some(k) = keep_name {
        keep.insert(k);
    }
    sorted.iter().filter(|it| !keep.contains(it.0.as_str())).map(|it| it.0.clone()).collect()
}

// ---- paths ----

fn is_unc(s: &str) -> bool {
    s.starts_with("\\\\") || s.starts_with("//")
}

/// A user-chosen backup folder: an existing absolute local directory, not a link.
pub fn validate_dir(s: &str) -> Result<PathBuf, String> {
    let s = s.trim();
    if s.is_empty() || is_unc(s) {
        return Err("Choose a folder on this computer.".into());
    }
    let p = PathBuf::from(s);
    if !p.is_absolute() {
        return Err("Choose a folder on this computer.".into());
    }
    let meta = fs::symlink_metadata(&p).map_err(|_| "That folder doesn't exist.".to_string())?;
    // read_link succeeds for symlinks and junctions (mount points) but not for OneDrive's
    // cloud-file reparse points, so synced folders stay allowed.
    if meta.file_type().is_symlink() || !meta.is_dir() || fs::read_link(&p).is_ok() {
        return Err("That isn't a folder Noir can use.".into());
    }
    let canon = fs::canonicalize(&p).map_err(|_| "That folder doesn't exist.".to_string())?;
    if is_forbidden_dir(&canon, &protected_roots(), other_profiles_root().as_deref(), own_profile().as_deref()) {
        return Err(if cfg!(windows) {
            "Choose a folder outside Windows and program folders."
        } else {
            "Choose a folder outside system and app folders."
        }
        .into());
    }
    Ok(p)
}

fn norm(p: &Path) -> String {
    let s = p.to_string_lossy().replace('/', "\\").to_lowercase();
    let s = s.strip_prefix("\\\\?\\").map(str::to_string).unwrap_or(s);
    s.trim_end_matches('\\').to_string()
}

fn within(p: &str, root: &str) -> bool {
    !root.is_empty() && (p == root || p.starts_with(&format!("{root}\\")))
}

/// True when `p` is inside a protected root, or inside the profiles folder but not the user's own profile.
pub fn is_forbidden_dir(p: &Path, protected: &[PathBuf], profiles: Option<&Path>, own: Option<&Path>) -> bool {
    let p = norm(p);
    if protected.iter().any(|r| within(&p, &norm(r))) {
        return true;
    }
    match profiles {
        Some(root) if within(&p, &norm(root)) => !own.is_some_and(|o| within(&p, &norm(o))),
        _ => false,
    }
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
    let pb = PathBuf::from(s);
    Some(fs::canonicalize(&pb).unwrap_or(pb))
}

#[cfg(windows)]
fn protected_roots() -> Vec<PathBuf> {
    use windows_sys::Win32::UI::Shell::*;
    [&FOLDERID_Windows, &FOLDERID_ProgramFiles, &FOLDERID_ProgramFilesX86, &FOLDERID_ProgramData,
     &FOLDERID_Startup, &FOLDERID_CommonStartup, &FOLDERID_Programs, &FOLDERID_CommonPrograms]
        .into_iter()
        .filter_map(known_folder)
        .collect()
}
#[cfg(windows)]
fn other_profiles_root() -> Option<PathBuf> {
    known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_UserProfiles)
}
#[cfg(windows)]
fn own_profile() -> Option<PathBuf> {
    known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_Profile)
}
/// macOS system and app folders. Canonical forms are added too, since `/etc` and `/var` resolve into `/private`.
#[cfg(target_os = "macos")]
fn protected_roots() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for r in ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/var", "/private", "/opt", "/cores"] {
        let p = PathBuf::from(r);
        if let Ok(c) = fs::canonicalize(&p) {
            if c != p {
                out.push(c);
            }
        }
        out.push(p);
    }
    // The user's own ~/Applications and login items are off limits too. The rest of ~/Library stays allowed so
    // iCloud Drive (~/Library/Mobile Documents) and cloud storage folders can hold backups.
    if let Some(home) = own_profile() {
        out.push(home.join("Applications"));
        out.push(home.join("Library").join("LaunchAgents"));
    }
    out
}
#[cfg(target_os = "macos")]
fn other_profiles_root() -> Option<PathBuf> {
    Some(PathBuf::from("/Users"))
}
#[cfg(target_os = "macos")]
fn own_profile() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_absolute())?;
    Some(fs::canonicalize(&home).unwrap_or(home))
}
#[cfg(not(any(windows, target_os = "macos")))]
fn protected_roots() -> Vec<PathBuf> { vec![] }
#[cfg(not(any(windows, target_os = "macos")))]
fn other_profiles_root() -> Option<PathBuf> { None }
#[cfg(not(any(windows, target_os = "macos")))]
fn own_profile() -> Option<PathBuf> { None }

fn default_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let docs = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(docs.join(DEFAULT_DIR_NAME))
}

/// The chosen folder, or the default one (created if missing).
fn resolve_dir(app: &AppHandle, dir: Option<&str>) -> Result<PathBuf, String> {
    match dir.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => validate_dir(d),
        None => {
            let d = default_dir(app)?;
            fs::create_dir_all(&d).map_err(|e| format!("Couldn't create the backup folder: {e}"))?;
            validate_dir(&d.to_string_lossy())
        }
    }
}

fn db_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

fn is_plain_file(p: &Path) -> bool {
    fs::symlink_metadata(p).map(|m| m.is_file()).unwrap_or(false)
}

/// Cheap check that a file can be one of our backups: a plain file, big enough, with SQLite's magic.
pub fn has_sqlite_header(p: &Path) -> bool {
    use std::io::Read;
    let Ok(meta) = fs::symlink_metadata(p) else { return false };
    if !meta.is_file() || meta.len() < MIN_BACKUP_BYTES {
        return false;
    }
    let mut buf = [0u8; 16];
    fs::File::open(p).and_then(|mut f| f.read_exact(&mut buf)).is_ok() && &buf == SQLITE_MAGIC
}

fn to_ms(at: NaiveDateTime) -> i64 {
    Local.from_local_datetime(&at).earliest().map(|t| t.timestamp_millis()).unwrap_or_else(|| at.and_utc().timestamp_millis())
}

/// Noir's backups in `dir`, newest first.
pub fn list_in(dir: &Path) -> Result<Vec<BackupInfo>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| format!("Couldn't read the backup folder: {e}"))?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((at, reason)) = parse_backup_name(&name) else { continue };
        if at > Local::now().naive_local() + MAX_FUTURE || !has_sqlite_header(&entry.path()) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else { continue };
        out.push(BackupInfo { path: entry.path().to_string_lossy().into_owned(), created_ms: to_ms(at), size: meta.len(), reason });
    }
    out.sort_by(|a, b| b.created_ms.cmp(&a.created_ms).then_with(|| b.path.cmp(&a.path)));
    Ok(out)
}

fn prune(dir: &Path, now: NaiveDateTime, just_made: &str) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let items: Vec<(String, NaiveDateTime, Reason)> = rd
        .flatten()
        .filter(|e| has_sqlite_header(&e.path()))
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            parse_backup_name(&n).map(|(at, r)| (n, at, r))
        })
        .collect();
    for name in retention_to_delete(&items, now, Some(just_made)) {
        let p = dir.join(&name);
        if is_plain_file(&p) {
            let _ = fs::remove_file(p);
        }
    }
}

// ---- note media ----

/// `<uuid>.<ext>`: the only names note media is saved under, so nothing else is copied or deleted.
pub fn is_media_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    stem.len() == 36
        && uuid::Uuid::parse_str(stem).is_ok()
        && (2..=5).contains(&ext.len())
        && ext.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn is_plain_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_dir()) && !crate::winpaths::is_reparse_point(p)
}

/// Copies `src` to `dest` through a temporary file, stamped `now` (a plain copy keeps the source's old time).
fn copy_stamped(src: &Path, dest: &Path, now: std::time::SystemTime) -> std::io::Result<()> {
    let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dest.with_file_name(format!(".{name}.partial"));
    let res = (|| {
        fs::copy(src, &tmp)?;
        fs::File::options().write(true).open(&tmp)?.set_modified(now)?;
        fs::rename(&tmp, dest)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

/// Copies live note media missing from `<dir>/note-media` and stamps every live file's copy `now`.
/// Returns how many files couldn't be copied.
pub fn sync_media(live: &Path, dir: &Path, now: std::time::SystemTime) -> Result<usize, String> {
    if !is_plain_dir(live) {
        return Ok(0);
    }
    let dest = dir.join(crate::note_media::MEDIA_DIR);
    if fs::symlink_metadata(&dest).is_err() {
        fs::create_dir(&dest).map_err(|e| format!("Couldn't create the media backup folder: {e}"))?;
    }
    if !is_plain_dir(&dest) {
        return Err("The backup folder's note-media isn't a plain folder.".into());
    }
    let mut failed = 0;
    for e in fs::read_dir(live).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !is_media_name(&name) || !is_plain_file(&e.path()) {
            continue;
        }
        let copy = dest.join(&name);
        let ok = match fs::symlink_metadata(&copy) {
            Ok(m) if m.is_file() => fs::File::options().write(true).open(&copy).and_then(|f| f.set_modified(now)).is_ok(),
            Ok(_) => true, // something else sits under that name: leave it alone
            Err(_) => copy_stamped(&e.path(), &copy, now).is_ok(),
        };
        failed += usize::from(!ok);
    }
    Ok(failed)
}

/// Removes media copies (and leftover partial copies) last stamped before `oldest_kept`, less a day of slack.
pub fn prune_media(dir: &Path, oldest_kept: std::time::SystemTime) {
    let media = dir.join(crate::note_media::MEDIA_DIR);
    if !is_plain_dir(&media) {
        return;
    }
    let cutoff = oldest_kept - std::time::Duration::from_secs(24 * 3600);
    let Ok(rd) = fs::read_dir(&media) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let ours = is_media_name(&name) || name.strip_prefix('.').and_then(|n| n.strip_suffix(".partial")).is_some_and(is_media_name);
        let stale = fs::symlink_metadata(e.path()).ok().filter(|m| m.is_file()).and_then(|m| m.modified().ok()).is_some_and(|t| t < cutoff);
        if ours && stale {
            let _ = fs::remove_file(e.path());
        }
    }
}

/// Copies media from `<dir>/note-media` that the live folder is missing (a restored note may need it).
pub fn restore_media(dir: &Path, live: &Path) -> usize {
    let from = dir.join(crate::note_media::MEDIA_DIR);
    if !is_plain_dir(&from) || (fs::symlink_metadata(live).is_err() && fs::create_dir_all(live).is_err()) || !is_plain_dir(live) {
        return 0;
    }
    let now = std::time::SystemTime::now();
    let mut copied = 0;
    for e in fs::read_dir(&from).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let target = live.join(&name);
        if is_media_name(&name) && is_plain_file(&e.path()) && fs::symlink_metadata(&target).is_err() && copy_stamped(&e.path(), &target, now).is_ok() {
            copied += 1;
        }
    }
    copied
}

fn live_media_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(crate::note_media::MEDIA_DIR))
}

/// After a backup: bring the media copies up to date, then drop copies no kept backup can need.
fn backup_media(live: &Path, dir: &Path) {
    match sync_media(live, dir, std::time::SystemTime::now()) {
        Ok(0) => {}
        Ok(n) => eprintln!("backup: {n} note media file(s) couldn't be copied"),
        Err(e) => eprintln!("backup: note media not copied: {e}"),
    }
    if let Some(oldest) = list_in(dir).ok().and_then(|l| l.iter().map(|b| b.created_ms).min()) {
        if let Ok(ms) = u64::try_from(oldest) {
            prune_media(dir, std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms));
        }
    }
}

// ---- sqlite ----

async fn open(path: &Path, read_only: bool) -> Result<sqlx::SqliteConnection, String> {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .read_only(read_only)
        .busy_timeout(std::time::Duration::from_secs(10))
        .connect()
        .await
        .map_err(|e| format!("Couldn't open the database: {e}"))
}

/// Snapshots `src` into `dir` under a temp name, then renames it to its backup name.
pub async fn snapshot(src: &Path, dir: &Path, reason: Reason, at: NaiveDateTime) -> Result<PathBuf, String> {
    let final_path = dir.join(backup_name(at, reason));
    if fs::symlink_metadata(&final_path).is_ok() {
        return Err("A backup was just made. Try again in a second.".into());
    }
    let tmp = dir.join(format!(".noir-backup-{}.partial", uuid::Uuid::new_v4().simple()));
    let mut conn = open(src, false).await?;
    // Fold the WAL into the main file first where possible; VACUUM INTO reads a consistent view either way.
    let _ = sqlx::query("PRAGMA wal_checkpoint(PASSIVE)").execute(&mut conn).await;
    let res = sqlx::query("VACUUM INTO ?").bind(tmp.to_string_lossy().into_owned()).execute(&mut conn).await;
    let _ = conn.close().await;
    if let Err(e) = res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Backup failed: {e}"));
    }
    if let Err(e) = fs::rename(&tmp, &final_path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Backup failed: {e}"));
    }
    Ok(final_path)
}

/// True when `path` is a readable SQLite database with a `todos` table.
pub async fn looks_like_noir_db(path: &Path) -> bool {
    let Ok(mut conn) = open(path, true).await else { return false };
    let ok = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'todos'")
        .fetch_one(&mut conn)
        .await
        .map(|n| n == 1)
        .unwrap_or(false)
        && sqlx::query_scalar::<_, String>("PRAGMA quick_check")
            .fetch_one(&mut conn)
            .await
            .map(|s| s == "ok")
            .unwrap_or(false);
    let _ = conn.close().await;
    ok
}

/// The highest applied migration version, or 0 when the table is missing.
pub async fn migration_version(path: &Path) -> Result<i64, String> {
    let mut conn = open(path, true).await?;
    let has = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'")
        .fetch_one(&mut conn).await.map_err(|e| e.to_string())?;
    let v = if has == 1 {
        sqlx::query_scalar::<_, Option<i64>>("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
            .fetch_one(&mut conn).await.map_err(|e| e.to_string())?.unwrap_or(0)
    } else {
        0
    };
    let _ = conn.close().await;
    Ok(v)
}

fn sidecar(p: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", p.display()))
}

fn write_result(db_dir: &Path, text: &str) {
    let p = db_dir.join(RESTORE_RESULT_FILE);
    if fs::symlink_metadata(&p).is_ok_and(|m| !m.is_file()) {
        return;
    }
    let _ = fs::write(p, text);
}

/// Swaps a staged restore into place. Call at startup before the SQL plugin opens the database.
/// The old database (with its WAL/SHM, renamed to match) is kept as `noir.db.before-restore`.
/// Returns whether a restore was applied.
pub fn apply_pending_restore(db_dir: &Path) -> Result<bool, String> {
    let staged = db_dir.join(RESTORE_FILE);
    let from_file = db_dir.join(RESTORE_FROM_FILE);
    match fs::symlink_metadata(&staged) {
        Ok(m) if m.is_file() => {}
        Ok(_) => {
            let _ = fs::remove_file(&staged);
            return Ok(false);
        }
        Err(_) => return Ok(false),
    }
    let from = fs::read_to_string(&from_file).ok().and_then(|t| t.trim().parse::<i64>().ok());
    let _ = fs::remove_file(&from_file);
    match swap_in(db_dir, &staged) {
        Ok(()) => {
            write_result(db_dir, &match from { Some(ms) => format!("ok {ms}"), None => "ok".into() });
            Ok(true)
        }
        Err(e) => {
            let _ = fs::remove_file(&staged);
            write_result(db_dir, &format!("failed: {e}"));
            Err(e)
        }
    }
}

/// Moves noir.db (+ -wal/-shm) aside as noir.db.before-restore, then `staged` into place. On any
/// failure everything moved so far is put back, so no WAL is ever separated from its database.
fn swap_in(db_dir: &Path, staged: &Path) -> Result<(), String> {
    let live = db_dir.join(DB_FILE);
    let old = db_dir.join(BEFORE_RESTORE_FILE);
    for suffix in ["", "-wal", "-shm"] {
        let p = sidecar(&old, suffix);
        if fs::symlink_metadata(&p).is_ok() {
            fs::remove_file(&p).map_err(|e| format!("couldn't clear the previous safety copy: {e}"))?;
        }
    }
    // (from, to) pairs already moved, undone in reverse on failure.
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    let undo = |moved: &Vec<(PathBuf, PathBuf)>| {
        for (from, to) in moved.iter().rev() {
            let _ = fs::rename(to, from);
        }
    };
    for suffix in ["", "-wal", "-shm"] {
        let (from, to) = (sidecar(&live, suffix), sidecar(&old, suffix));
        if fs::symlink_metadata(&from).is_err() {
            continue;
        }
        if let Err(e) = fs::rename(&from, &to) {
            undo(&moved);
            return Err(format!("couldn't move the current data aside: {e}"));
        }
        moved.push((from, to));
    }
    // Anything still beside noir.db would be applied to the restored file: refuse.
    if ["-wal", "-shm"].iter().any(|x| fs::symlink_metadata(sidecar(&live, x)).is_ok()) {
        undo(&moved);
        return Err("the database is still in use".into());
    }
    if let Err(e) = fs::rename(staged, &live) {
        undo(&moved);
        return Err(format!("couldn't put the backup in place: {e}"));
    }
    Ok(())
}

// ---- commands ----

#[tauri::command]
pub async fn backup_now(app: AppHandle, dir: Option<String>, reason: String) -> Result<BackupInfo, String> {
    let reason = Reason::parse(&reason).ok_or("Unknown backup reason.")?;
    let dir = resolve_dir(&app, dir.as_deref())?;
    let src = db_dir(&app)?.join(DB_FILE);
    let now = Local::now().naive_local();
    let path = snapshot(&src, &dir, reason, now).await?;
    prune(&dir, now, &backup_name(now, reason));
    if let Some(live) = live_media_dir(&app) {
        let d = dir.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || backup_media(&live, &d)).await;
    }
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(BackupInfo { path: path.to_string_lossy().into_owned(), created_ms: to_ms(now), size, reason })
}

#[tauri::command]
pub async fn backup_list(app: AppHandle, dir: Option<String>) -> Result<Vec<BackupInfo>, String> {
    list_in(&resolve_dir(&app, dir.as_deref())?)
}

#[tauri::command]
pub async fn backup_default_dir(app: AppHandle) -> Result<String, String> {
    Ok(default_dir(&app)?.to_string_lossy().into_owned())
}

/// Validates `path`, backs up the current data, then stages `path` for the next start.
/// `dir` is the backup folder in use (None = default); `path` must be one of Noir's backups in it.
#[tauri::command]
pub async fn backup_restore(app: AppHandle, dir: Option<String>, path: String) -> Result<(), String> {
    if is_unc(&path) || !Path::new(&path).is_absolute() {
        return Err("That isn't one of Noir's backups.".into());
    }
    let dir = resolve_dir(&app, dir.as_deref())?;
    let file = PathBuf::from(&path);
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let canon_dir = fs::canonicalize(&dir).map_err(|e| e.to_string())?;
    let parent_ok = file.parent().and_then(|p| fs::canonicalize(p).ok()).is_some_and(|p| p == canon_dir);
    if parse_backup_name(&name).is_none() || !parent_ok || !is_plain_file(&file) {
        return Err("That isn't one of Noir's backups.".into());
    }
    let ddir = db_dir(&app)?;
    let live = ddir.join(DB_FILE);
    let partial = ddir.join(format!("{RESTORE_FILE}.partial"));
    let staged = ddir.join(RESTORE_FILE);
    for p in [&partial, &staged] {
        if fs::symlink_metadata(p).is_ok() {
            fs::remove_file(p).map_err(|e| e.to_string())?;
        }
    }
    // Copy first and check the copy, so the file can't change between the check and the swap.
    fs::copy(&file, &partial).map_err(|e| format!("Couldn't copy the backup: {e}"))?;
    if let Err(e) = check_restorable(&partial, &live).await {
        let _ = fs::remove_file(&partial);
        return Err(e);
    }
    let now = Local::now().naive_local();
    if let Err(e) = snapshot(&live, &dir, Reason::PreRestore, now).await {
        let _ = fs::remove_file(&partial);
        return Err(e);
    }
    let created_ms = parse_backup_name(&name).map(|(at, _)| to_ms(at)).unwrap_or(0);
    let _ = fs::write(ddir.join(RESTORE_FROM_FILE), created_ms.to_string());
    fs::rename(&partial, &staged).map_err(|e| {
        let _ = fs::remove_file(&partial);
        format!("Couldn't stage the backup: {e}")
    })?;
    // Extra files are harmless (they're pruned once no note uses them), so this runs before the restart.
    if let Some(live) = live_media_dir(&app) {
        let _ = tauri::async_runtime::spawn_blocking(move || restore_media(&dir, &live)).await;
    }
    Ok(())
}

/// The copy must be a sound Noir database no newer than this app's schema.
async fn check_restorable(copy: &Path, live: &Path) -> Result<(), String> {
    if !has_sqlite_header(copy) || !looks_like_noir_db(copy).await {
        return Err("That backup is damaged or isn't a Noir database.".into());
    }
    let theirs = migration_version(copy).await.map_err(|_| "That backup is damaged or isn't a Noir database.".to_string())?;
    let ours = migration_version(live).await?;
    if theirs > ours {
        return Err("That backup was made by a newer version of Noir. Update Noir, then try again.".into());
    }
    Ok(())
}

/// Drops a staged restore (and its partial copy and date marker), e.g. when the relaunch failed.
#[tauri::command]
pub async fn backup_cancel_restore(app: AppHandle) -> Result<(), String> {
    clear_staged(&db_dir(&app)?)
}

fn clear_staged(db_dir: &Path) -> Result<(), String> {
    for name in [RESTORE_FILE, &format!("{RESTORE_FILE}.partial"), RESTORE_FROM_FILE] {
        let p = db_dir.join(name);
        if fs::symlink_metadata(&p).is_ok() {
            fs::remove_file(&p).map_err(|e| format!("Couldn't cancel the restore: {e}"))?;
        }
    }
    Ok(())
}

/// The outcome of the last restore ("ok <created_ms>", "ok" or "failed: <reason>"), once; then cleared.
#[tauri::command]
pub async fn backup_restore_result(app: AppHandle) -> Result<Option<String>, String> {
    let p = db_dir(&app)?.join(RESTORE_RESULT_FILE);
    if !is_plain_file(&p) {
        return Ok(None);
    }
    let text = fs::read_to_string(&p).ok().map(|t| t.chars().take(500).collect::<String>());
    let _ = fs::remove_file(&p);
    Ok(text)
}

#[tauri::command]
pub async fn backup_open_dir(app: AppHandle, dir: Option<String>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = resolve_dir(&app, dir.as_deref())?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dt(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap()
    }
    fn item(s: &str, r: Reason) -> (String, NaiveDateTime, Reason) {
        let at = dt(s);
        (backup_name(at, r), at, r)
    }
    fn tmpdir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("noir-backup-test-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn name_round_trips() {
        let at = dt("2026-12-21 14:30:05");
        let n = backup_name(at, Reason::PreUpdate);
        assert_eq!(n, "noir-2026-12-21-143005-pre-update.db");
        assert_eq!(parse_backup_name(&n), Some((at, Reason::PreUpdate)));
    }

    #[test]
    fn foreign_names_are_ignored() {
        for n in ["noir.db", "noir-2026-12-21-143005.db", "noir-2026-12-21-143005-other.db", "x-2026-12-21-143005-daily.db",
                  "noir-2026-13-21-143005-daily.db", "noir-2026-12-21-143005-daily.db.partial", "noir-+026-12-21-143005-daily.db"] {
            assert_eq!(parse_backup_name(n), None, "{n}");
        }
    }

    #[test]
    fn keeps_newest_per_day_for_seven_days() {
        let mut items = vec![];
        for d in 1..=9 {
            items.push(item(&format!("2026-12-{d:02} 08:00:00"), Reason::Daily));
            items.push(item(&format!("2026-12-{d:02} 20:00:00"), Reason::Manual));
        }
        let del: HashSet<String> = retention_to_delete(&items, dt("2026-12-09 21:00:00"), None).into_iter().collect();
        for d in 3..=9 {
            assert!(!del.contains(&backup_name(dt(&format!("2026-12-{d:02} 20:00:00")), Reason::Manual)));
            assert!(del.contains(&backup_name(dt(&format!("2026-12-{d:02} 08:00:00")), Reason::Daily)));
        }
        // Dec 1 and 2 fall in ISO week 49 (Mon Nov 30 to Sun Dec 6): only the newest is kept as that week's.
        assert!(!del.contains(&backup_name(dt("2026-12-02 20:00:00"), Reason::Manual)));
        assert!(del.contains(&backup_name(dt("2026-12-01 20:00:00"), Reason::Manual)));
    }

    #[test]
    fn keeps_four_weekly_beyond_daily() {
        // One backup a day for 60 days ending 2026-12-21 (a Monday).
        let end = dt("2026-12-21 09:00:00");
        let items: Vec<_> = (0..60).map(|i| { let at = end - Duration::days(i); (backup_name(at, Reason::Daily), at, Reason::Daily) }).collect();
        let del: HashSet<String> = retention_to_delete(&items, end, None).into_iter().collect();
        let kept: Vec<NaiveDate> = items.iter().filter(|i| !del.contains(&i.0)).map(|i| i.1.date()).collect();
        assert_eq!(kept.len(), 11);
        // Daily: Dec 15 to Dec 21. Weekly: the newest left in the ISO weeks starting Dec 14, Dec 7, Nov 30, Nov 23.
        let want = ["2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18", "2026-12-17", "2026-12-16", "2026-12-15",
                    "2026-12-14", "2026-12-13", "2026-12-06", "2026-11-29"];
        assert_eq!(kept.iter().map(|d| d.to_string()).collect::<Vec<_>>(), want);
    }

    #[test]
    fn protected_kept_for_fourteen_days_only() {
        let now = dt("2026-12-21 12:00:00");
        let mut items: Vec<_> = (0..7).map(|i| item(&format!("2026-12-{:02} 09:00:00", 21 - i), Reason::Daily)).collect();
        let recent = item("2026-12-15 08:00:00", Reason::PreUpdate);
        let restore = item("2026-12-08 08:00:00", Reason::PreRestore);
        let old = item("2026-11-01 08:00:00", Reason::PreUpdate);
        let old2 = item("2026-11-02 08:00:00", Reason::Manual);
        items.extend([recent.clone(), restore.clone(), old.clone(), old2.clone()]);
        let del = retention_to_delete(&items, now, None);
        assert!(!del.contains(&recent.0));
        assert!(!del.contains(&restore.0));
        // Old week of Oct 26 to Nov 1: Nov 1 (Sunday) is that week's only backup, so it survives as a weekly.
        assert!(!del.contains(&old.0));
        assert!(!del.contains(&old2.0));
        let many: Vec<_> = (0..40).map(|i| item(&format!("2026-11-{:02} 07:00:00", 30 - (i % 30)), Reason::Manual)).collect();
        let mut all = items.clone();
        all.extend(many);
        all.sort_by(|a, b| a.0.cmp(&b.0));
        all.dedup_by(|a, b| a.0 == b.0);
        let del = retention_to_delete(&all, now, None);
        assert!(del.contains(&old.0), "pre-update older than 14 days goes once weeklies are full");
    }

    #[test]
    fn rejects_bad_dirs() {
        assert!(validate_dir(r"\\server\share").is_err());
        assert!(validate_dir("//server/share").is_err());
        assert!(validate_dir("relative\\dir").is_err());
        assert!(validate_dir("").is_err());
        let d = tmpdir();
        assert!(validate_dir(&d.to_string_lossy()).is_ok());
        let f = d.join("file.txt");
        fs::write(&f, b"x").unwrap();
        assert!(validate_dir(&f.to_string_lossy()).is_err());
        assert!(validate_dir(&d.join("missing").to_string_lossy()).is_err());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn apply_restore_swaps_and_keeps_old() {
        let d = tmpdir();
        fs::write(d.join(DB_FILE), b"old").unwrap();
        fs::write(d.join("noir.db-wal"), b"wal").unwrap();
        fs::write(d.join("noir.db-shm"), b"shm").unwrap();
        assert_eq!(apply_pending_restore(&d), Ok(false));
        fs::write(d.join(RESTORE_FILE), b"new").unwrap();
        assert_eq!(apply_pending_restore(&d), Ok(true));
        assert_eq!(fs::read(d.join(DB_FILE)).unwrap(), b"new");
        assert_eq!(fs::read(d.join(BEFORE_RESTORE_FILE)).unwrap(), b"old");
        assert_eq!(fs::read(d.join("noir.db.before-restore-wal")).unwrap(), b"wal");
        assert!(!d.join("noir.db-wal").exists() && !d.join("noir.db-shm").exists() && !d.join(RESTORE_FILE).exists());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn snapshot_lists_and_validates() {
        tauri::async_runtime::block_on(async {
            let d = tmpdir();
            let src = d.join(DB_FILE);
            let mut c = SqliteConnectOptions::new().filename(&src).create_if_missing(true).connect().await.unwrap();
            sqlx::query("PRAGMA journal_mode = WAL").execute(&mut c).await.unwrap();
            sqlx::query("CREATE TABLE todos (id TEXT)").execute(&mut c).await.unwrap();
            sqlx::query("INSERT INTO todos VALUES ('a')").execute(&mut c).await.unwrap();
            let at = dt("2026-12-21 10:00:00");
            // Snapshot while the writer connection stays open.
            let p = snapshot(&src, &d, Reason::Manual, at).await.unwrap();
            assert!(snapshot(&src, &d, Reason::Manual, at).await.is_err(), "no overwrite");
            c.close().await.unwrap();
            assert!(looks_like_noir_db(&p).await);
            let junk = d.join(backup_name(dt("2026-12-20 10:00:00"), Reason::Daily));
            fs::write(&junk, b"not a database").unwrap();
            assert!(!looks_like_noir_db(&junk).await);
            let list = list_in(&d).unwrap();
            assert_eq!(list.len(), 1, "files without the SQLite header are not listed");
            assert_eq!(list[0].path, p.to_string_lossy());
            assert!(fs::read_dir(&d).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".partial")));
            assert_eq!(migration_version(&p).await.unwrap(), 0);
            let mut c = SqliteConnectOptions::new().filename(&p).connect().await.unwrap();
            sqlx::query("CREATE TABLE _sqlx_migrations (version INTEGER, success BOOLEAN)").execute(&mut c).await.unwrap();
            sqlx::query("INSERT INTO _sqlx_migrations VALUES (5, 1), (6, 1), (9, 0)").execute(&mut c).await.unwrap();
            c.close().await.unwrap();
            assert_eq!(migration_version(&p).await.unwrap(), 6);
            let _ = fs::remove_dir_all(d);
        });
    }

    #[test]
    fn future_backups_never_count_or_get_deleted() {
        let now = dt("2026-12-21 12:00:00");
        let mut items: Vec<_> = (0..20).map(|i| item(&format!("2099-01-{:02} 00:00:00", i + 1), Reason::Daily)).collect();
        let real: Vec<_> = (0..7).map(|i| item(&format!("2026-12-{:02} 09:00:00", 21 - i), Reason::Daily)).collect();
        items.extend(real.clone());
        let del = retention_to_delete(&items, now, None);
        assert!(real.iter().all(|r| !del.contains(&r.0)), "planted future files don't push real ones out");
        assert!(del.iter().all(|n| !n.starts_with("noir-2099")), "future files are ignored, not deleted");
        // Within a day ahead (clock skew) still counts.
        let soon = item("2026-12-22 08:00:00", Reason::Daily);
        assert!(!retention_to_delete(&[soon.clone()], now, None).contains(&soon.0));
    }

    #[test]
    fn just_made_backup_is_never_deleted() {
        let now = dt("2026-12-21 12:00:00");
        let items: Vec<_> = (0..7).map(|i| item(&format!("2026-12-{:02} 09:00:00", 21 - i), Reason::Daily)).collect();
        let mut all = items.clone();
        let mine = item("2026-12-21 08:00:00", Reason::Manual); // older than the day's newest
        all.push(mine.clone());
        assert!(retention_to_delete(&all, now, None).contains(&mine.0));
        assert!(!retention_to_delete(&all, now, Some(&mine.0)).contains(&mine.0));
    }

    #[test]
    fn header_check() {
        let d = tmpdir();
        let good = d.join("a.db");
        let mut bytes = SQLITE_MAGIC.to_vec();
        bytes.resize(4096, 0);
        fs::write(&good, &bytes).unwrap();
        assert!(has_sqlite_header(&good));
        let small = d.join("b.db");
        fs::write(&small, SQLITE_MAGIC).unwrap();
        assert!(!has_sqlite_header(&small));
        let wrong = d.join("c.db");
        fs::write(&wrong, vec![7u8; 4096]).unwrap();
        assert!(!has_sqlite_header(&wrong));
        assert!(!has_sqlite_header(&d));
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn forbidden_dirs() {
        let prot = [PathBuf::from(r"C:\Windows"), PathBuf::from(r"C:\Program Files")];
        let profiles = PathBuf::from(r"C:\Users");
        let own = PathBuf::from(r"C:\Users\Me");
        let f = |p: &str| is_forbidden_dir(Path::new(p), &prot, Some(&profiles), Some(&own));
        assert!(f(r"C:\Windows"));
        assert!(f(r"c:\windows\System32"));
        assert!(f(r"\\?\C:\Program Files\App"));
        assert!(f(r"C:\Users\Other\Documents"));
        assert!(f(r"C:\Users"));
        assert!(!f(r"C:\Users\Me\Documents\Noir Backups"));
        assert!(!f(r"\\?\C:\Users\Me"));
        assert!(!f(r"C:\WindowsBackups"));
        assert!(!f(r"D:\Backups"));
        #[cfg(windows)]
        {
            assert!(validate_dir(&protected_roots()[0].to_string_lossy()).is_err(), "real Windows folder refused");
            assert!(!protected_roots().is_empty());
        }
    }

    #[test]
    fn forbidden_unix_dirs() {
        let prot = [PathBuf::from("/System"), PathBuf::from("/private"), PathBuf::from("/Users/me/Library/LaunchAgents")];
        let profiles = PathBuf::from("/Users");
        let own = PathBuf::from("/Users/me");
        let f = |p: &str| is_forbidden_dir(Path::new(p), &prot, Some(&profiles), Some(&own));
        assert!(f("/System/Library"));
        assert!(f("/private/etc"));
        assert!(f("/Users/other/Documents"));
        assert!(f("/Users/Shared"));
        assert!(f("/Users/me/Library/LaunchAgents/x"));
        assert!(!f("/Users/me/Library/Mobile Documents"));
        assert!(!f("/Users/me/Documents/Noir Backups"));
        assert!(!f("/Volumes/Backup"));
        assert!(!f("/SystemBackups"));
        #[cfg(target_os = "macos")]
        assert!(validate_dir("/etc").is_err(), "real system folder refused");
    }

    #[test]
    fn failed_swap_keeps_original_and_reports() {
        let d = tmpdir();
        fs::write(d.join(DB_FILE), b"old").unwrap();
        fs::write(d.join("noir.db-wal"), b"wal").unwrap();
        fs::write(d.join(RESTORE_FILE), b"new").unwrap();
        // A leftover that can't be cleared (a non-empty directory) blocks the swap before anything moves.
        let stuck = d.join("noir.db.before-restore-wal");
        fs::create_dir_all(stuck.join("x")).unwrap();
        assert!(apply_pending_restore(&d).is_err());
        assert_eq!(fs::read(d.join(DB_FILE)).unwrap(), b"old");
        assert_eq!(fs::read(d.join("noir.db-wal")).unwrap(), b"wal");
        let r = fs::read_to_string(d.join(RESTORE_RESULT_FILE)).unwrap();
        assert!(r.starts_with("failed: "), "{r}");
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn swap_moves_back_on_failed_sidecar() {
        let d = tmpdir();
        fs::write(d.join(DB_FILE), b"old").unwrap();
        fs::write(d.join("noir.db-wal"), b"wal").unwrap();
        // The final rename fails (nothing staged), so the moved database and WAL must come back.
        assert!(swap_in(&d, &d.join("missing-staged")).is_err());
        assert_eq!(fs::read(d.join(DB_FILE)).unwrap(), b"old");
        assert_eq!(fs::read(d.join("noir.db-wal")).unwrap(), b"wal");
        assert!(!d.join(BEFORE_RESTORE_FILE).exists());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn cancel_clears_staged_files() {
        let d = tmpdir();
        fs::write(d.join(DB_FILE), b"live").unwrap();
        for n in [RESTORE_FILE, "noir.db.restore.partial", RESTORE_FROM_FILE] {
            fs::write(d.join(n), b"x").unwrap();
        }
        clear_staged(&d).unwrap();
        clear_staged(&d).unwrap();
        assert_eq!(apply_pending_restore(&d), Ok(false));
        assert_eq!(fs::read(d.join(DB_FILE)).unwrap(), b"live");
        let _ = fs::remove_dir_all(d);
    }

    #[cfg(windows)]
    #[test]
    fn junction_dir_refused() {
        let d = tmpdir();
        let target = d.join("target");
        fs::create_dir_all(&target).unwrap();
        let link = d.join("link");
        let ok = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&target).output().map(|o| o.status.success()).unwrap_or(false);
        if ok {
            assert!(validate_dir(&link.to_string_lossy()).is_err());
        }
        assert!(validate_dir(&target.to_string_lossy()).is_ok());
        let _ = fs::remove_dir_all(d);
    }

    #[test]
    fn success_writes_result_with_date() {
        let d = tmpdir();
        fs::write(d.join(DB_FILE), b"old").unwrap();
        fs::write(d.join(RESTORE_FILE), b"new").unwrap();
        fs::write(d.join(RESTORE_FROM_FILE), "1766300000000").unwrap();
        assert_eq!(apply_pending_restore(&d), Ok(true));
        assert_eq!(fs::read_to_string(d.join(RESTORE_RESULT_FILE)).unwrap(), "ok 1766300000000");
        assert!(!d.join(RESTORE_FROM_FILE).exists());
        let _ = fs::remove_dir_all(d);
    }

    const PNG: &str = "0f8fad5b-d9cb-469f-a165-70867728950e.png";
    const MP4: &str = "7c9e6679-7425-40de-944b-e07fc1f90ae7.mp4";
    fn mtime(p: &Path) -> std::time::SystemTime {
        fs::metadata(p).unwrap().modified().unwrap()
    }

    #[test]
    fn media_names() {
        assert!(is_media_name(PNG));
        assert!(!is_media_name("notes.png"));
        assert!(!is_media_name("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_media_name("0f8fad5b-d9cb-469f-a165-70867728950e.p/g"));
    }

    #[test]
    fn media_is_copied_stamped_and_pruned() {
        let (live, dir) = (tmpdir(), tmpdir());
        fs::write(live.join(PNG), b"png").unwrap();
        fs::write(live.join("stray.txt"), b"x").unwrap();
        let t1 = std::time::UNIX_EPOCH + std::time::Duration::from_secs(2_000_000_000);
        assert_eq!(sync_media(&live, &dir, t1).unwrap(), 0);
        let copy = dir.join("note-media").join(PNG);
        assert_eq!(fs::read(&copy).unwrap(), b"png");
        assert_eq!(mtime(&copy), t1, "a fresh copy carries the backup time, not the source's");
        assert!(!dir.join("note-media").join("stray.txt").exists());

        // The image is deleted from notes; a later backup keeps the copy but no longer stamps it.
        fs::remove_file(live.join(PNG)).unwrap();
        fs::write(live.join(MP4), b"mp4").unwrap();
        let t2 = t1 + std::time::Duration::from_secs(40 * 24 * 3600);
        sync_media(&live, &dir, t2).unwrap();
        assert_eq!(mtime(&copy), t1);
        assert_eq!(mtime(&dir.join("note-media").join(MP4)), t2);

        // A backup from t1 is still kept: nothing goes.
        prune_media(&dir, t1);
        assert!(copy.exists());
        // Every backup that could reference the image is gone: the copy goes, the live video's copy stays.
        prune_media(&dir, t2);
        assert!(!copy.exists());
        assert!(dir.join("note-media").join(MP4).exists());
    }

    #[test]
    fn restore_brings_back_only_missing_media() {
        let (live, dir) = (tmpdir(), tmpdir());
        fs::create_dir(dir.join("note-media")).unwrap();
        fs::write(dir.join("note-media").join(PNG), b"old").unwrap();
        fs::write(dir.join("note-media").join(MP4), b"backup").unwrap();
        fs::write(dir.join("note-media").join("evil.exe"), b"x").unwrap();
        fs::write(live.join(MP4), b"live").unwrap();
        assert_eq!(restore_media(&dir, &live), 1);
        assert_eq!(fs::read(live.join(PNG)).unwrap(), b"old");
        assert_eq!(fs::read(live.join(MP4)).unwrap(), b"live", "a live file is never overwritten");
        assert!(!live.join("evil.exe").exists());
    }

}
