//! Alarm scheduler + sound commands.
//! Contract (see src/lib/native.ts):
//!   alarms_sync(alarms: Vec<AlarmDto>)
//!   alarm_snooze(id, minutes) / alarm_dismiss(id)
//!   sound_play(source, looped) / sound_stop()
//!   sound_import(src_path) -> ImportedSound
//!   event "alarm-fired" with payload AlarmDto
use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use chrono::{DateTime, Datelike, Local};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::audio;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlarmDto {
    pub id: String,
    pub time: String,
    pub label: String,
    pub repeat_days: Vec<u8>,
    /// "YYYY-MM-DD" for one-off alarms (repeat_days empty); None for repeating.
    pub date: Option<String>,
    pub sound: String,
    pub snooze_min: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSound {
    pub name: String,
    pub file_path: String,
}

#[derive(Default)]
struct Sched {
    alarms: Vec<AlarmDto>,
    /// One-time re-fires created by snooze, kept in memory only.
    snoozes: Vec<(DateTime<Local>, AlarmDto)>,
    /// alarm id -> "YYYY-MM-DD HH:MM" of its last fire, so an alarm never fires twice in a minute.
    last_fired: HashMap<String, String>,
    /// Alarm whose sound is currently looping, if any.
    ringing: Option<String>,
    /// Last fired copy of each alarm, so a one-off alarm can still be snoozed after the UI disables it.
    fired: HashMap<String, AlarmDto>,
}

static SCHED: LazyLock<Mutex<Sched>> = LazyLock::new(|| Mutex::new(Sched::default()));

fn sched() -> MutexGuard<'static, Sched> {
    SCHED.lock().unwrap_or_else(|e| e.into_inner())
}

pub const SOUND_EXTS: [&str; 4] = ["mp3", "wav", "ogg", "flac"];

pub fn init(app: &AppHandle) {
    audio::init();
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("noir-alarms".into()).spawn(move || loop {
        let due = collect_due(Local::now());
        for a in due {
            fire(&app, a);
        }
        // Wake shortly after the next second boundary.
        let ms = 1000 - Local::now().timestamp_subsec_millis().min(999) as u64;
        std::thread::sleep(Duration::from_millis(ms + 5));
    });
    if let Err(e) = spawned {
        eprintln!("[noir] failed to start alarm scheduler: {e}");
    }
}

/// Picks every alarm (and snooze) that should ring at `now`, marking them fired.
fn collect_due(now: DateTime<Local>) -> Vec<AlarmDto> {
    let hm = now.format("%H:%M").to_string();
    let today = now.format("%Y-%m-%d").to_string();
    let minute_key = format!("{today} {hm}");
    let weekday = now.weekday().num_days_from_sunday() as u8;

    let mut s = sched();
    let mut due = Vec::new();

    let matching: Vec<AlarmDto> = s
        .alarms
        .iter()
        .filter(|a| {
            a.enabled
                && a.time == hm
                && (a.repeat_days.contains(&weekday) || a.date.as_deref() == Some(today.as_str()))
        })
        .cloned()
        .collect();
    for a in matching {
        if s.last_fired.get(&a.id) != Some(&minute_key) {
            s.last_fired.insert(a.id.clone(), minute_key.clone());
            due.push(a);
        }
    }

    let (ready, pending): (Vec<_>, Vec<_>) = std::mem::take(&mut s.snoozes).into_iter().partition(|(at, _)| *at <= now);
    s.snoozes = pending;
    for (_, a) in ready {
        if !due.iter().any(|d| d.id == a.id) {
            s.last_fired.insert(a.id.clone(), minute_key.clone());
            due.push(a);
        }
    }
    if let Some(last) = due.last() {
        s.ringing = Some(last.id.clone());
    }
    for a in &due {
        s.fired.insert(a.id.clone(), a.clone());
    }
    due
}

fn fire(app: &AppHandle, a: AlarmDto) {
    crate::show_main_window(app);
    if let Err(e) = app.emit("alarm-fired", &a) {
        eprintln!("[noir] emit alarm-fired failed: {e}");
    }
    audio::play(&a.sound, true);
    let title = if a.label.trim().is_empty() { "Alarm".to_string() } else { a.label.clone() };
    let body = format!("{} · Noir", display_time(&a.time));
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        eprintln!("[noir] notification failed: {e}");
    }
}

/// "07:05" -> "7:05 AM"
fn display_time(hm: &str) -> String {
    let mut it = hm.split(':');
    match (it.next().and_then(|h| h.parse::<u32>().ok()), it.next()) {
        (Some(h), Some(m)) => {
            let (h12, ap) = match h {
                0 => (12, "AM"),
                1..=11 => (h, "AM"),
                12 => (12, "PM"),
                _ => (h - 12, "PM"),
            };
            format!("{h12}:{m} {ap}")
        }
        _ => hm.to_string(),
    }
}

/// Stops the looping sound if it belongs to `id` (or was started by the frontend, e.g. for a queued alarm).
fn stop_if_ringing(s: &mut Sched, id: &str) {
    if s.ringing.as_deref().is_none_or(|r| r == id) {
        s.ringing = None;
        audio::stop();
    }
}

#[tauri::command]
pub fn alarms_sync(alarms: Vec<AlarmDto>) {
    let mut s = sched();
    s.alarms = alarms;
}

#[tauri::command]
pub fn alarm_snooze(id: String, minutes: u32) {
    let mut s = sched();
    stop_if_ringing(&mut s, &id);
    let minutes = minutes.clamp(1, 24 * 60);
    let dto = s
        .fired
        .get(&id)
        .cloned()
        .or_else(|| s.alarms.iter().find(|a| a.id == id).cloned());
    let dto = match dto {
        Some(a) => a,
        // Not in the synced list (e.g. a one-off alarm that was just disabled): keep a minimal copy.
        None => AlarmDto {
            id: id.clone(),
            time: Local::now().format("%H:%M").to_string(),
            label: String::new(),
            repeat_days: vec![],
            date: None,
            sound: "builtin:noir".into(),
            snooze_min: minutes,
            enabled: true,
        },
    };
    s.snoozes.retain(|(_, a)| a.id != id);
    let at = Local::now() + chrono::Duration::minutes(minutes as i64);
    s.snoozes.push((at, dto));
}

#[tauri::command]
pub fn alarm_dismiss(id: String) {
    let mut s = sched();
    stop_if_ringing(&mut s, &id);
    s.snoozes.retain(|(_, a)| a.id != id);
}

#[tauri::command]
pub fn sound_play(source: String, looped: bool) {
    sched().ringing = None;
    audio::play(&source, looped);
}

#[tauri::command]
pub fn sound_stop() {
    sched().ringing = None;
    audio::stop();
}

#[tauri::command]
pub fn sound_import(app: AppHandle, src_path: String) -> Result<ImportedSound, String> {
    let src = Path::new(&src_path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "The file has no extension.".to_string())?;
    if !SOUND_EXTS.contains(&ext.as_str()) {
        return Err(format!("Unsupported sound format .{ext}. Use mp3, wav, ogg or flac."));
    }
    if !src.is_file() {
        return Err("The selected file doesn't exist.".into());
    }
    let name = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Custom sound").to_string();
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("sounds");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the sounds folder: {e}"))?;
    let dest = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
    std::fs::copy(src, &dest).map_err(|e| format!("Couldn't copy the sound: {e}"))?;
    Ok(ImportedSound { name, file_path: dest.to_string_lossy().into_owned() })
}
