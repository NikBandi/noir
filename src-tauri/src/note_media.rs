//! Local storage for images and videos pasted or imported into Notes.
//! Files live under `<app_data_dir>/note-media/<uuid>.<ext>` and are served via Tauri's asset protocol.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const MEDIA_DIR: &str = "note-media";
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

/// Percent-decodes a header value written with `encodeURIComponent` (invalid escapes are kept as typed).
fn pct_decode(s: &str) -> String {
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn header(request: &tauri::ipc::Request<'_>, name: &str) -> Option<String> {
    request.headers().get(name).and_then(|v| v.to_str().ok()).map(pct_decode).filter(|v| !v.is_empty())
}

/// Save pasted or dropped image/video bytes into `<app_data_dir>/note-media/`. The bytes arrive as the raw
/// request body (not a JSON number array, which costs gigabytes for a large video); the type and file name come
/// in the `x-noir-mime` and `x-noir-name` headers, percent-encoded.
#[tauri::command]
pub async fn note_media_save_bytes(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<SavedMedia, String> {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("Couldn't read the pasted file.".into());
    };
    let mime = header(&request, "x-noir-mime");
    let filename = header(&request, "x-noir-name");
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
    if raw.is_empty() {
        return Err("That file is empty.".into());
    }
    check_size(kind, raw.len() as u64)?;
    let bytes = raw.clone();
    tauri::async_runtime::spawn_blocking(move || {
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

const IMAGE_EXTS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"];
const VIDEO_EXTS: [&str; 6] = ["mp4", "m4v", "webm", "mov", "ogv", "ogg"];

/// Copy one picked image or video into `<app_data_dir>/note-media/`.
fn import_file(app: &AppHandle, src: &Path) -> Result<SavedMedia, String> {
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
    let dir = media_dir(app)?;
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
}

/// Ask for an image or video with the system picker, opened here so the webview never names a path (no
/// arbitrary files, no network shares), then copy it into note-media. Returns null when cancelled.
#[tauri::command]
pub async fn note_media_pick_import(app: AppHandle, kind: String) -> Result<Option<SavedMedia>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (title, filter, exts): (&str, &str, &[&str]) = match kind.as_str() {
        "image" => ("Insert image", "Images", &IMAGE_EXTS),
        "video" => ("Insert video", "Videos", &VIDEO_EXTS),
        _ => return Err("Unknown media type.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().set_title(title).add_filter(filter, exts).blocking_pick_file();
        let Some(fp) = picked else { return Ok(None) };
        let src = fp.into_path().map_err(|e| e.to_string())?;
        import_file(&app, &src).map(Some)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_header_names() {
        assert_eq!(pct_decode("caf%C3%A9%20photo.png"), "café photo.png");
        assert_eq!(pct_decode("plain.png"), "plain.png");
        assert_eq!(pct_decode("50%"), "50%");
        assert_eq!(pct_decode("bad%zz.png"), "bad%zz.png");
    }

    #[test]
    fn picker_filters_match_the_accepted_formats() {
        for e in IMAGE_EXTS { assert_eq!(classify_ext(e).map(|c| c.0), Some("image"), "{e}"); }
        for e in VIDEO_EXTS { assert_eq!(classify_ext(e).map(|c| c.0), Some("video"), "{e}"); }
    }
}
