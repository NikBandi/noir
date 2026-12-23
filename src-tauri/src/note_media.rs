//! Local storage for images and videos pasted or imported into Notes.
//! Files live under `<app_data_dir>/note-media/<uuid>.<ext>` and are served via Tauri's asset protocol.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const MEDIA_DIR: &str = "note-media";
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 250 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedMedia {
    pub path: String,
    pub kind: String,
    pub mime: String,
    pub name: String,
}

fn media_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Couldn't find the app data folder: {e}"))?
        .join(MEDIA_DIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the note-media folder: {e}"))?;
    Ok(dir)
}

fn classify_ext(ext: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some(("image", "image/png", "png")),
        "jpg" | "jpeg" => Some(("image", "image/jpeg", "jpg")),
        "gif" => Some(("image", "image/gif", "gif")),
        "webp" => Some(("image", "image/webp", "webp")),
        "avif" => Some(("image", "image/avif", "avif")),
        "bmp" => Some(("image", "image/bmp", "bmp")),
        "svg" => Some(("image", "image/svg+xml", "svg")),
        "mp4" | "m4v" => Some(("video", "video/mp4", "mp4")),
        "webm" => Some(("video", "video/webm", "webm")),
        "mov" => Some(("video", "video/quicktime", "mov")),
        "ogv" | "ogg" => Some(("video", "video/ogg", "ogv")),
        _ => None,
    }
}

fn classify_mime(mime: &str) -> Option<(&'static str, &'static str, &'static str)> {
    let base = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match base.as_str() {
        "image/png" => Some(("image", "image/png", "png")),
        "image/jpeg" | "image/jpg" => Some(("image", "image/jpeg", "jpg")),
        "image/gif" => Some(("image", "image/gif", "gif")),
        "image/webp" => Some(("image", "image/webp", "webp")),
        "image/avif" => Some(("image", "image/avif", "avif")),
        "image/bmp" | "image/x-ms-bmp" => Some(("image", "image/bmp", "bmp")),
        "image/svg+xml" => Some(("image", "image/svg+xml", "svg")),
        "video/mp4" | "video/x-m4v" => Some(("video", "video/mp4", "mp4")),
        "video/webm" => Some(("video", "video/webm", "webm")),
        "video/quicktime" => Some(("video", "video/quicktime", "mov")),
        "video/ogg" => Some(("video", "video/ogg", "ogv")),
        _ => None,
    }
}

fn check_size(kind: &str, bytes: u64) -> Result<(), String> {
    let max = if kind == "video" { MAX_VIDEO_BYTES } else { MAX_IMAGE_BYTES };
    if bytes > max {
        return Err(format!(
            "That {kind} is {} MB. {kind}s can be at most {} MB.",
            bytes.div_ceil(1024 * 1024),
            max / (1024 * 1024)
        ));
    }
    Ok(())
}

fn clean_name(raw: Option<&str>, fallback: &str) -> String {
    raw.and_then(|s| Path::new(s).file_name().and_then(|f| f.to_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

/// Save raw pasted/dropped image or video bytes into `<app_data_dir>/note-media/`.
#[tauri::command]
pub async fn note_media_save_bytes(
    app: AppHandle,
    bytes: Vec<u8>,
    mime: Option<String>,
    filename: Option<String>,
) -> Result<SavedMedia, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let info = mime
            .as_deref()
            .and_then(classify_mime)
            .or_else(|| {
                filename
                    .as_deref()
                    .and_then(|f| Path::new(f).extension().and_then(|e| e.to_str()))
                    .and_then(classify_ext)
            })
            .ok_or_else(|| "Unsupported media format. Use PNG, JPG, GIF, WebP, SVG, MP4, WebM, or MOV.".to_string())?;
        let (kind, canonical_mime, ext) = info;
        if bytes.is_empty() {
            return Err("That file is empty.".into());
        }
        check_size(kind, bytes.len() as u64)?;
        let dir = media_dir(&app)?;
        let dest = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
        std::fs::write(&dest, &bytes).map_err(|e| format!("Couldn't save the {kind}: {e}"))?;
        let fallback = if kind == "video" { "video" } else { "image" };
        Ok(SavedMedia {
            path: dest.to_string_lossy().into_owned(),
            kind: kind.to_string(),
            mime: canonical_mime.to_string(),
            name: clean_name(filename.as_deref(), fallback),
        })
    })
    .await
    .map_err(|e| format!("Couldn't save the media: {e}"))?
}

/// Copy an image or video picked from disk into `<app_data_dir>/note-media/`.
#[tauri::command]
pub async fn note_media_import_file(app: AppHandle, src_path: String) -> Result<SavedMedia, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&src_path);
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .ok_or_else(|| "That file has no extension.".to_string())?;
        let (kind, canonical_mime, norm_ext) = classify_ext(ext)
            .ok_or_else(|| "Unsupported media format. Use PNG, JPG, GIF, WebP, SVG, MP4, WebM, or MOV.".to_string())?;
        let meta = std::fs::metadata(src).map_err(|e| format!("Couldn't read that file: {e}"))?;
        if !meta.is_file() {
            return Err("Please pick a file.".into());
        }
        check_size(kind, meta.len())?;
        let dir = media_dir(&app)?;
        let dest = dir.join(format!("{}.{norm_ext}", uuid::Uuid::new_v4()));
        std::fs::copy(src, &dest).map_err(|e| format!("Couldn't copy the {kind}: {e}"))?;
        let name = src
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(if kind == "video" { "video" } else { "image" })
            .to_string();
        Ok(SavedMedia {
            path: dest.to_string_lossy().into_owned(),
            kind: kind.to_string(),
            mime: canonical_mime.to_string(),
            name,
        })
    })
    .await
    .map_err(|e| format!("Couldn't import the media: {e}"))?
}

/// Remove files in `<app_data_dir>/note-media/` that are not in `keep_paths` and older than 60s
/// (the grace window protects media pasted into an open note that hasn't flushed to SQLite yet).
#[tauri::command]
pub async fn note_media_prune(app: AppHandle, keep_paths: Vec<String>) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Couldn't find the app data folder: {e}"))?
            .join(MEDIA_DIR);
        if !dir.is_dir() {
            return Ok(0);
        }
        let keep: std::collections::HashSet<String> = keep_paths
            .into_iter()
            .map(|p| p.replace('\\', "/").to_ascii_lowercase())
            .collect();
        let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        let mut removed = 0u32;
        for entry in std::fs::read_dir(&dir).map_err(|e| format!("Couldn't read note-media: {e}"))? {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let key = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
            if keep.contains(&key) {
                continue;
            }
            let is_old = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| t < cutoff)
                .unwrap_or(false);
            if is_old && std::fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    })
    .await
    .map_err(|e| format!("Couldn't clean up unused media: {e}"))?
}
