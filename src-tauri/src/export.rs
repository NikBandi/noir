//! Data export (Settings > Export). The webview builds the file contents; these commands only write them,
//! and only where the user picked in a dialog these commands open themselves: an absolute local path, never a UNC share, never through a
//! symlink. Entry paths are relative and checked component by component.

use serde::Deserialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

#[derive(Deserialize)]
pub struct ExportFile {
    /// Relative, forward slashes, such as `School/Essay.md`.
    pub path: String,
    pub contents: String,
}

/// Single-file kinds `export_save_file` may write, with their dialog filter names.
const KINDS: [(&str, &str); 4] = [("csv", "CSV"), ("ics", "iCalendar"), ("md", "Markdown"), ("json", "JSON")];

/// The most an export may hold in all, in bytes of file contents.
const MAX_TOTAL: usize = 200 * 1024 * 1024;

fn too_big() -> String {
    "The export is too large (over 200 MB).".into()
}

fn check_size(files: &[ExportFile]) -> Result<(), String> {
    let total = files.iter().try_fold(0usize, |n, f| n.checked_add(f.contents.len()).filter(|t| *t <= MAX_TOTAL));
    total.map(|_| ()).ok_or_else(too_big)
}

/// Windows device names (CON, NUL, COM1 …), also with an extension such as `CON.md`.
fn is_reserved(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

/// An absolute local path the user chose. Rejects UNC (`\\server`, `//server`, `\\?\`), relative paths,
/// drive-relative paths (`C:foo`), `..`, `:` after the drive (alternate data streams) and device names.
fn check_dest(dest: &str) -> Result<PathBuf, String> {
    let bad = || Err("Choose a folder on this computer.".to_string());
    if dest.is_empty() || dest.contains('\0') || dest.starts_with("\\\\") || dest.starts_with("//") {
        return bad();
    }
    let p = Path::new(dest);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return bad();
    }
    #[cfg(windows)]
    {
        // Only a plain drive letter, such as C:\.
        match p.components().next() {
            Some(Component::Prefix(pre)) if matches!(pre.kind(), std::path::Prefix::Disk(_)) => {}
            _ => return bad(),
        }
    }
    let rest = if cfg!(windows) { dest.get(2..).unwrap_or("") } else { dest };
    if rest.contains(':') {
        return bad();
    }
    for c in p.components() {
        if let Component::Normal(name) = c {
            if is_reserved(&name.to_string_lossy()) {
                return bad();
            }
        }
    }
    Ok(p.to_path_buf())
}

/// A relative entry path: forward slashes only, each part a plain file name.
fn check_rel(path: &str) -> Result<Vec<&str>, String> {
    let err = || Err(format!("Bad file name in export: {path}"));
    if path.is_empty() || path.len() > 1024 || path.starts_with('/') {
        return err();
    }
    let parts: Vec<&str> = path.split('/').collect();
    for part in &parts {
        if part.is_empty()
            || *part == "."
            || *part == ".."
            || part.ends_with(' ')
            || part.ends_with('.')
            || is_reserved(part)
            || part.chars().any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return err();
        }
    }
    Ok(parts)
}

/// Not a symlink (or junction); a missing path is fine.
fn not_link(p: &Path) -> Result<(), String> {
    match fs::symlink_metadata(p) {
        Ok(m) if m.file_type().is_symlink() => Err("That location is a link. Choose another.".into()),
        #[cfg(windows)]
        Ok(m) if {
            use std::os::windows::fs::MetadataExt;
            m.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT
        } =>
        {
            Err("That location is a link. Choose another.".into())
        }
        _ => Ok(()),
    }
}

fn export_folder_name() -> String {
    format!("Noir export {}", chrono::Local::now().format("%Y-%m-%d"))
}

/// Writes `bytes` to `dest` through a new temp file in the same folder, then renames it into place: an
/// existing link at `dest` is replaced, never followed.
fn replace_file(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    not_link(dest)?;
    let dir = dest.parent().ok_or("Choose a folder on this computer.")?;
    if !dir.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    not_link(dir)?;
    let tmp = dir.join(format!(".noir-export-{}.tmp", uuid::Uuid::new_v4()));
    let res = (|| {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        fs::rename(&tmp, dest).map_err(|e| e.to_string())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

fn write_folder(dest: &Path, files: &[ExportFile]) -> Result<PathBuf, String> {
    if !dest.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    not_link(dest)?;
    let base = export_folder_name();
    // create_dir fails if the name exists, so the folder is always new and ours.
    let mut root = dest.join(&base);
    let mut n = 2;
    loop {
        match fs::create_dir(&root) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 100 => {
                root = dest.join(format!("{base} ({n})"));
                n += 1;
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let res = write_entries(&root, files);
    if res.is_err() {
        // The folder is new and ours: don't leave half an export behind.
        let _ = fs::remove_dir_all(&root);
    }
    res.map(|()| root)
}

fn write_entries(root: &Path, files: &[ExportFile]) -> Result<(), String> {
    for f in files {
        let parts = check_rel(&f.path)?;
        let mut p = root.to_path_buf();
        for dir in &parts[..parts.len() - 1] {
            p.push(dir);
            if !p.exists() {
                fs::create_dir(&p).map_err(|e| e.to_string())?;
            }
        }
        p.push(parts[parts.len() - 1]);
        let mut out = OpenOptions::new().write(true).create_new(true).open(&p).map_err(|e| e.to_string())?;
        out.write_all(f.contents.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn zip_bytes(files: &[ExportFile]) -> Result<Vec<u8>, String> {
    use ::zip::write::SimpleFileOptions;
    let base = export_folder_name();
    let mut w = ::zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(::zip::CompressionMethod::Deflated);
    let mut seen = std::collections::HashSet::new();
    for f in files {
        check_rel(&f.path)?;
        if !seen.insert(f.path.to_lowercase()) {
            return Err(format!("Duplicate file in export: {}", f.path));
        }
        w.start_file(format!("{base}/{}", f.path), opts).map_err(|e| e.to_string())?;
        w.write_all(f.contents.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(w.finish().map_err(|e| e.to_string())?.into_inner())
}

fn check_files(files: &[ExportFile]) -> Result<(), String> {
    check_size(files)?;
    files.iter().try_for_each(|f| check_rel(&f.path).map(|_| ()))
}

/// Writes one export file (tasks.csv, calendar.ics …) at `dest`, whose extension must be `kind`.
fn write_single(dest: &str, kind: &str, contents: &str) -> Result<String, String> {
    let dest = check_dest(dest)?;
    let ok = dest.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case(kind));
    if !ok || !KINDS.iter().any(|(k, _)| *k == kind) {
        return Err("Save as .csv, .ics, .md or .json.".into());
    }
    replace_file(&dest, contents.as_bytes())?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Writes `files` as one .zip at `dest`, holding a `Noir export YYYY-MM-DD` folder.
fn write_zip(dest: &str, files: &[ExportFile]) -> Result<String, String> {
    let dest = check_dest(dest)?;
    check_files(files)?;
    if !dest.extension().is_some_and(|e| e.eq_ignore_ascii_case("zip")) {
        return Err("The file name must end in .zip.".into());
    }
    replace_file(&dest, &zip_bytes(files)?)?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Writes `files` into a new `Noir export YYYY-MM-DD` folder inside the existing folder `dest`.
fn write_to_folder(dest: &str, files: &[ExportFile]) -> Result<String, String> {
    let dest = check_dest(dest)?;
    check_files(files)?;
    Ok(write_folder(&dest, files)?.to_string_lossy().into_owned())
}

/// A file name for the save dialog: no folders, falls back to `fallback`.
fn dialog_name(name: &str, fallback: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    if base.is_empty() { fallback.into() } else { base.into() }
}

fn picked(p: Option<tauri_plugin_dialog::FilePath>) -> Result<Option<String>, String> {
    match p {
        None => Ok(None),
        Some(fp) => fp.into_path().map(|p| Some(p.to_string_lossy().into_owned())).map_err(|e| e.to_string()),
    }
}

/// Asks where to save with the system dialog, opened here so the webview never names the path, then
/// writes the file. `kind` is csv, ics, md or json. Returns the path written, or null when cancelled.
#[tauri::command]
pub async fn export_save_file(app: tauri::AppHandle, kind: String, default_name: String, contents: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let filter = KINDS.iter().find(|(k, _)| *k == kind).map(|(_, n)| *n).ok_or("Unknown export type.")?;
    if contents.len() > MAX_TOTAL {
        return Err(too_big());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let dest = app
            .dialog()
            .file()
            .add_filter(filter, &[kind.as_str()])
            .set_file_name(dialog_name(&default_name, &format!("export.{kind}")))
            .blocking_save_file();
        match picked(dest)? {
            None => Ok(None),
            Some(d) => write_single(&d, &kind, &contents).map(Some),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Asks where to save a .zip of `files`, then writes it. Returns the path written, or null when cancelled.
#[tauri::command]
pub async fn export_save_zip(app: tauri::AppHandle, default_name: String, files: Vec<ExportFile>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    check_files(&files)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dest = app
            .dialog()
            .file()
            .add_filter("Zip", &["zip"])
            .set_file_name(dialog_name(&default_name, "noir-export.zip"))
            .blocking_save_file();
        match picked(dest)? {
            None => Ok(None),
            Some(d) => write_zip(&d, &files).map(Some),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Asks for a folder, then writes `files` into a new dated folder inside it. Returns that folder, or null
/// when cancelled.
#[tauri::command]
pub async fn export_save_folder(app: tauri::AppHandle, files: Vec<ExportFile>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    check_files(&files)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dest = app.dialog().file().set_title("Export to folder").blocking_pick_folder();
        match picked(dest)? {
            None => Ok(None),
            Some(d) => write_to_folder(&d, &files).map(Some),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    #[test]
    fn rejects_unc_and_relative_dest() {
        for d in ["", "\\\\server\\share", "//server/share", "\\\\?\\C:\\x", "relative\\dir", "C:foo", "C:\\a\\..\\b", "/../x"] {
            assert!(check_dest(d).is_err(), "{d}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn accepts_unix_paths() {
        assert!(check_dest("/Users/me/Documents").is_ok());
        assert!(check_dest("/Volumes/USB/Exports").is_ok());
        assert!(check_dest("/Users/me/../x").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn accepts_drive_paths() {
        assert!(check_dest("C:\\Users\\me\\Documents").is_ok());
        assert!(check_dest("D:/Exports").is_ok());
    }

    #[test]
    fn relative_paths() {
        assert_eq!(check_rel("a/b.md").unwrap(), vec!["a", "b.md"]);
        assert!(check_rel("Notes (2).md").is_ok());
        for p in ["", "/abs.md", "../up.md", "a/../b", "a//b", "./a", "a\\b", "C:/x", "c:x", "a/b:stream", "trail.", "sp ", "a\u{0}b", "a\nb"] {
            assert!(check_rel(p).is_err(), "{p:?}");
        }
    }

    fn tmp_dir() -> PathBuf {
        let d = std::env::temp_dir().join(format!("noir-export-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&d).unwrap();
        d
    }

    fn file(path: &str, contents: &str) -> ExportFile {
        ExportFile { path: path.into(), contents: contents.into() }
    }

    #[test]
    fn rejects_streams_and_device_names() {
        for d in ["C:\\a\\b:stream", "C:\\x.md:evil", "C:\\CON", "C:\\dir\\nul.txt", "C:\\COM1\\x", "C:\\a\\lpt9.md", "/tmp/aux"] {
            assert!(check_dest(d).is_err(), "{d}");
        }
        for p in ["CON", "con.md", "a/NUL", "Prn.txt", "x/COM3.md", "LPT1", "aux .md"] {
            assert!(check_rel(p).is_err(), "{p}");
        }
        for p in ["CONSOLE.md", "COM10.md", "COM0", "nullable.md", "a/LPT.md"] {
            assert!(check_rel(p).is_ok(), "{p}");
        }
    }

    #[test]
    fn size_cap() {
        let big = "x".repeat(MAX_TOTAL / 2 + 1);
        assert!(check_size(&[file("a.md", &big)]).is_ok());
        assert!(check_size(&[file("a.md", &big), file("b.md", &big)]).is_err());
    }

    #[test]
    fn dialog_names() {
        assert_eq!(dialog_name("tasks.csv", "x"), "tasks.csv");
        assert_eq!(dialog_name("..\\..\\evil.csv", "x"), "evil.csv");
        assert_eq!(dialog_name("", "x"), "x");
    }

    #[test]
    fn writes_a_new_dated_folder_each_time() {
        let d = tmp_dir();
        let dest = d.to_string_lossy().into_owned();
        let a = write_to_folder(&dest, &[file("School/Essay.md", "hi"), file("top.md", "x")]).unwrap();
        let b = write_to_folder(&dest, &[file("top.md", "y")]).unwrap();
        assert_ne!(a, b);
        assert_eq!(fs::read_to_string(Path::new(&a).join("School").join("Essay.md")).unwrap(), "hi");
        assert_eq!(fs::read_to_string(Path::new(&b).join("top.md")).unwrap(), "y");
        assert!(Path::new(&b).file_name().unwrap().to_string_lossy().ends_with("(2)"));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn bad_entry_writes_nothing() {
        let d = tmp_dir();
        assert!(write_to_folder(&d.to_string_lossy(), &[file("ok.md", ""), file("../evil.md", "")]).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn failed_folder_write_is_removed() {
        let d = tmp_dir();
        // Passes check_rel (case-sensitive set) but collides on a case-insensitive file system, or fails on
        // the duplicate create_new everywhere.
        assert!(write_folder(&d, &[file("a.md", "1"), file("a.md", "2")]).is_err());
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn writes_zip_and_single_files() {
        let d = tmp_dir();
        let z = d.join("noir-export.zip");
        write_zip(&z.to_string_lossy(), &[file("a/b.md", "hello")]).unwrap();
        let mut ar = ::zip::ZipArchive::new(File::open(&z).unwrap()).unwrap();
        assert_eq!(ar.len(), 1);
        assert!(ar.by_index(0).unwrap().name().unwrap().ends_with("/a/b.md"));
        assert!(write_zip(&d.join("x.exe").to_string_lossy(), &[]).is_err());

        let csv = d.join("tasks.csv");
        write_single(&csv.to_string_lossy(), "csv", "a,b").unwrap();
        write_single(&csv.to_string_lossy(), "csv", "c,d").unwrap();
        assert_eq!(fs::read_to_string(&csv).unwrap(), "c,d");
        assert!(write_single(&d.join("run.bat").to_string_lossy(), "bat", "x").is_err());
        assert!(write_single(&d.join("t.ics").to_string_lossy(), "csv", "x").is_err());
        fs::remove_dir_all(d).unwrap();
    }
}
