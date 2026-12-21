//! Alarm scheduler + sound commands.
//! Contract (see src/lib/native.ts):
//!   alarms_sync(alarms: Vec<AlarmDto>)
//!   alarm_snooze(id, minutes) / alarm_dismiss(id)
//!   sound_play(source, looped) / sound_stop()
//!   sound_import(src_path) -> ImportedSound
//!   alarms_missed() -> Vec<MissedAlarm> / alarms_missed_clear()
//!   event "alarm-fired" with payload AlarmDto
//!   event "alarms-missed" with payload Vec<MissedAlarm> (newly missed ones)
//!
//! Lateness policy: Windows can't wake a sleeping laptop for Noir, and Noir can't ring while it's closed.
//! An occurrence noticed up to RING_LATE_MAX_MIN late (a stalled tick, a short sleep) still rings. Anything
//! later, and anything that came due while Noir wasn't running (from the last heartbeat to launch), is
//! recorded as *missed* (up to MISSED_LOOKBACK_H back) and reported, never rung retroactively.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::audio;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

/// Occurrences noticed up to this late (sleep, a stalled thread) still ring; later ones are reported as missed.
const RING_LATE_MAX_MIN: i64 = 10;
/// Missed occurrences older than this aren't reported.
const MISSED_LOOKBACK_H: i64 = 12;
/// How often the scheduler records that Noir is alive (used at the next launch to find missed alarms).
const HEARTBEAT_SECS: i64 = 30;
/// At most this many missed entries are kept for the notice.
const MAX_MISSED: usize = 20;
/// Largest custom sound accepted by sound_import.
const MAX_SOUND_BYTES: u64 = 50 * 1024 * 1024;

/// An occurrence that came due while Noir was closed or the machine was asleep, and didn't ring.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedAlarm {
    pub alarm: AlarmDto,
    /// When it should have rung (epoch ms).
    pub at_ms: i64,
}

#[derive(Default)]
struct Sched {
    /// Missed occurrences not yet cleared by the user (shown as an in-app notice).
    missed: Vec<MissedAlarm>,
    /// Missed occurrences not yet announced (event + Windows notification).
    unannounced: Vec<MissedAlarm>,
    /// (last heartbeat of the previous run, this launch): checked for missed alarms at the first sync.
    closed_gap: Option<(DateTime<Utc>, DateTime<Utc>)>,
    alarms: Vec<AlarmDto>,
    /// One-time re-fires created by snooze. Persisted to `snoozes.json` so they survive a restart.
    snoozes: Vec<(DateTime<Utc>, AlarmDto)>,
    /// alarm id -> "YYYY-MM-DD HH:MM" of the occurrence it last fired for, so an occurrence fires once.
    last_fired: HashMap<String, String>,
    /// Alarm whose sound is currently looping, if any ("" = a loop started by the frontend).
    ringing: Option<String>,
    /// Last fired copy of each alarm, so a one-off alarm can still be snoozed after the UI disables it.
    fired: HashMap<String, AlarmDto>,
    /// End of the window already checked; each tick checks (last_tick, now].
    last_tick: Option<DateTime<Utc>>,
    /// The frontend has sent the alarm list at least once (until then the window keeps growing).
    synced: bool,
    /// Snoozes changed and need saving.
    snoozes_dirty: bool,
}

static SCHED: LazyLock<Mutex<Sched>> = LazyLock::new(|| Mutex::new(Sched::default()));
static SNOOZE_FILE: OnceLock<PathBuf> = OnceLock::new();
static HEARTBEAT_FILE: OnceLock<PathBuf> = OnceLock::new();

/// Records "Noir was running at this moment". Called periodically, after alarms fire, and before quitting.
pub fn save_heartbeat() {
    if let Some(path) = HEARTBEAT_FILE.get() {
        if let Err(e) = std::fs::write(path, Utc::now().timestamp_millis().to_string()) {
            eprintln!("[noir] saving alarm heartbeat failed: {e}");
        }
    }
}

fn load_heartbeat(path: &Path) -> Option<DateTime<Utc>> {
    let ms: i64 = std::fs::read_to_string(path).ok()?.trim().parse().ok()?;
    DateTime::<Utc>::from_timestamp_millis(ms)
}

fn sched() -> MutexGuard<'static, Sched> {
    SCHED.lock().unwrap_or_else(|e| e.into_inner())
}

pub const SOUND_EXTS: [&str; 4] = ["mp3", "wav", "ogg", "flac"];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedSnooze {
    at_ms: i64,
    alarm: AlarmDto,
}

/// Writes the snoozes to disk if they changed. Called with the scheduler lock held (the file is tiny).
fn persist_snoozes(s: &mut Sched) {
    if !s.snoozes_dirty {
        return;
    }
    s.snoozes_dirty = false;
    let Some(path) = SNOOZE_FILE.get() else { return };
    let saved: Vec<SavedSnooze> =
        s.snoozes.iter().map(|(at, a)| SavedSnooze { at_ms: at.timestamp_millis(), alarm: a.clone() }).collect();
    let res = serde_json::to_vec(&saved)
        .map_err(|e| e.to_string())
        .and_then(|bytes| std::fs::write(path, bytes).map_err(|e| e.to_string()));
    if let Err(e) = res {
        eprintln!("[noir] saving snoozes failed: {e}");
    }
}

fn load_snoozes(path: &Path) -> Vec<(DateTime<Utc>, AlarmDto)> {
    let Ok(bytes) = std::fs::read(path) else { return vec![] };
    let saved: Vec<SavedSnooze> = serde_json::from_slice(&bytes).unwrap_or_default();
    saved
        .into_iter()
        .filter_map(|s| DateTime::<Utc>::from_timestamp_millis(s.at_ms).map(|at| (at, s.alarm)))
        .collect()
}

pub fn init(app: &AppHandle) {
    audio::init();
    {
        let mut s = sched();
        // Ticks before the first alarms_sync don't advance past process start, so nothing due while
        // the UI boots is lost.
        let launch = Utc::now();
        s.last_tick = Some(launch);
        if let Ok(dir) = app.path().app_data_dir() {
            let _ = std::fs::create_dir_all(&dir);
            audio::set_sounds_dir(dir.join("sounds"));
            let path = dir.join("snoozes.json");
            s.snoozes = load_snoozes(&path);
            let _ = SNOOZE_FILE.set(path);
            let hb = dir.join("alarm-heartbeat");
            // No heartbeat (first run): nothing can have been missed.
            s.closed_gap = load_heartbeat(&hb).filter(|t| *t < launch).map(|t| (t, launch));
            let _ = HEARTBEAT_FILE.set(hb);
        }
    }
    save_heartbeat();
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("noir-alarms".into()).spawn(move || {
        let mut last_beat = Utc::now();
        loop {
            let (due, missed) = collect_due(Local::now());
            let fired = !due.is_empty();
            for a in due {
                fire(&app, a);
            }
            if !missed.is_empty() {
                announce_missed(&app, &missed);
            }
            let now = Utc::now();
            // A jump (sleep/hibernate) also refreshes it, but only after the tick above has looked at the gap.
            if fired || (now - last_beat).num_seconds() >= HEARTBEAT_SECS || now < last_beat {
                save_heartbeat();
                last_beat = now;
            }
        // Wake shortly after the next second boundary.
        let ms = 1000 - Local::now().timestamp_subsec_millis().min(999) as u64;
            std::thread::sleep(Duration::from_millis(ms + 5));
        }
    });
    if let Err(e) = spawned {
        eprintln!("[noir] failed to start alarm scheduler: {e}");
    }
}

/// Picks every alarm (and snooze) that should ring at `now`, marking them fired, plus newly missed ones.
fn collect_due(now: DateTime<Local>) -> (Vec<AlarmDto>, Vec<MissedAlarm>) {
    let mut s = sched();
    let due = s.collect(now);
    persist_snoozes(&mut s);
    (due, std::mem::take(&mut s.unannounced))
}

fn announce_missed(app: &AppHandle, missed: &[MissedAlarm]) {
    if let Err(e) = app.emit("alarms-missed", missed) {
        eprintln!("[noir] emit alarms-missed failed: {e}");
    }
    let describe = |m: &MissedAlarm| {
        let t = DateTime::<Utc>::from_timestamp_millis(m.at_ms)
            .map(|t| t.with_timezone(&Local).format("%H:%M").to_string())
            .unwrap_or_else(|| m.alarm.time.clone());
        let label = m.alarm.label.trim();
        if label.is_empty() { display_time(&t) } else { format!("{} {label}", display_time(&t)) }
    };
    let body = match missed {
        [one] => describe(one),
        [first, rest @ ..] => format!("{} and {} more", describe(first), rest.len()),
        [] => return,
    };
    if let Err(e) = app.notification().builder().title("Missed while Noir was closed or asleep").body(body).show() {
        eprintln!("[noir] notification failed: {e}");
    }
}

fn parse_hm(hm: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(hm, "%H:%M").ok()
}

/// The instant `time` happens on local `date`. In a fall-back overlap it's the first instance; in a
/// spring-forward gap it's the first valid minute after the skipped time.
fn occurrence<Tz: TimeZone>(tz: &Tz, date: NaiveDate, time: NaiveTime) -> Option<DateTime<Utc>> {
    let mut local = date.and_time(time);
    for _ in 0..=180 {
        if let Some(t) = tz.from_local_datetime(&local).earliest() {
            return Some(t.with_timezone(&Utc));
        }
        local += chrono::Duration::minutes(1);
    }
    None
}

/// Every occurrence of the enabled `alarms` in (start, end], oldest first, with its dedupe key.
fn occurrences_in<Tz: TimeZone>(
    alarms: &[AlarmDto],
    tz: &Tz,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
) -> Vec<(AlarmDto, DateTime<Utc>, String)> {
    let mut out = Vec::new();
    let last_day = end.with_timezone(tz).date_naive();
    for a in alarms.iter().filter(|a| a.enabled) {
        let Some(time) = parse_hm(&a.time) else { continue };
        let mut day = start.with_timezone(tz).date_naive();
        while day <= last_day {
            let day_key = day.format("%Y-%m-%d").to_string();
            let weekday = day.weekday().num_days_from_sunday() as u8;
            let applies = a.repeat_days.contains(&weekday) || a.date.as_deref() == Some(day_key.as_str());
            if applies {
                if let Some(at) = occurrence(tz, day, time) {
                    if at > start && at <= end {
                        out.push((a.clone(), at, format!("{day_key} {}", a.time)));
                    }
                }
            }
            let Some(next) = day.succ_opt() else { break };
            day = next;
        }
    }
    out.sort_by_key(|(_, at, _)| *at);
    out
}

impl Sched {
    /// Collects alarms whose occurrence falls in (last_tick, now] plus due snoozes. Occurrences more than
    /// RING_LATE_MAX_MIN late (machine asleep) and those that passed while Noir was closed are recorded
    /// as missed instead of ringing.
    fn collect<Tz: TimeZone>(&mut self, now: DateTime<Tz>) -> Vec<AlarmDto> {
        if !self.synced {
            return vec![];
        }
        let tz = now.timezone();
        let now_utc = now.with_timezone(&Utc);
        let ring_floor = now_utc - chrono::Duration::minutes(RING_LATE_MAX_MIN);
        let missed_floor = now_utc - chrono::Duration::hours(MISSED_LOOKBACK_H);

        // Alarms that came due while Noir wasn't running (needs the synced list, so it's done here).
        let mut closed_until = None;
        if let Some((from, to)) = self.closed_gap.take() {
            closed_until = Some(to);
            for (a, at, key) in occurrences_in(&self.alarms, &tz, from.max(missed_floor), to.min(now_utc)) {
                self.last_fired.insert(a.id.clone(), key);
                self.add_missed(a, at);
            }
        }

        let start = match self.last_tick {
            Some(t) => t.max(missed_floor).min(now_utc),
            // First check: just this minute.
            None => now_utc - chrono::Duration::seconds(now_utc.timestamp() % 60) - chrono::Duration::milliseconds(1),
        };
        self.last_tick = Some(now_utc);

        let mut due: Vec<AlarmDto> = Vec::new();
        for (a, at, key) in occurrences_in(&self.alarms, &tz, start, now_utc) {
            if self.last_fired.get(&a.id) == Some(&key) || due.iter().any(|d| d.id == a.id) {
                continue;
            }
            self.last_fired.insert(a.id.clone(), key);
            if at >= ring_floor {
                due.push(a);
            } else {
                self.add_missed(a, at);
            }
        }

        let (ready, pending): (Vec<_>, Vec<_>) = std::mem::take(&mut self.snoozes).into_iter().partition(|(at, _)| *at <= now_utc);
        self.snoozes = pending;
        if !ready.is_empty() {
            self.snoozes_dirty = true;
        }
        for (at, a) in ready {
            let while_closed = closed_until.is_some_and(|t| at <= t);
            if at >= ring_floor && !while_closed {
                if !due.iter().any(|d| d.id == a.id) {
                    due.push(a);
                }
            } else if at >= missed_floor {
                // Came due long ago (app closed, machine asleep): reported, not rung late.
                self.add_missed(a, at);
            }
        }
        if let Some(last) = due.last() {
            self.ringing = Some(last.id.clone());
        }
        for a in &due {
            self.fired.insert(a.id.clone(), a.clone());
        }
        due
    }

    fn add_missed(&mut self, alarm: AlarmDto, at: DateTime<Utc>) {
        let at_ms = at.timestamp_millis();
        if self.missed.iter().any(|m| m.alarm.id == alarm.id && m.at_ms == at_ms) {
            return;
        }
        let m = MissedAlarm { alarm, at_ms };
        self.unannounced.push(m.clone());
        self.missed.push(m);
        if self.missed.len() > MAX_MISSED {
            let extra = self.missed.len() - MAX_MISSED;
            self.missed.drain(..extra);
        }
    }

    /// Replaces the alarm list. Snoozes of alarms that were disabled, or whose time or sound changed,
    /// are cancelled. A fired one-off alarm is disabled by the UI right away, so its snooze is kept
    /// while it's absent from the list.
    fn sync(&mut self, alarms: Vec<AlarmDto>) {
        let before = self.snoozes.len();
        let mut changed = false;
        self.snoozes.retain_mut(|(_, sn)| match alarms.iter().find(|a| a.id == sn.id) {
            Some(a) if a.time != sn.time || a.sound != sn.sound => false,
            // A switched-off repeating alarm drops its snooze; one-offs are cancelled by alarm_dismiss.
            Some(a) if !a.enabled && !a.repeat_days.is_empty() => false,
            Some(a) => {
                if *a != *sn {
                    *sn = a.clone();
                    changed = true;
                }
                true
            }
            None => sn.repeat_days.is_empty(),
        });
        if changed || self.snoozes.len() != before {
            self.snoozes_dirty = true;
        }
        self.alarms = alarms;
        self.synced = true;
    }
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
    if s.ringing.as_deref().is_none_or(|r| r.is_empty() || r == id) {
        s.ringing = None;
        audio::stop();
    }
}

#[tauri::command]
pub fn alarms_sync(alarms: Vec<AlarmDto>) {
    let mut s = sched();
    s.sync(alarms);
    persist_snoozes(&mut s);
}

/// Missed occurrences the user hasn't dismissed yet (oldest first).
#[tauri::command]
pub fn alarms_missed() -> Vec<MissedAlarm> {
    sched().missed.clone()
}

#[tauri::command]
pub fn alarms_missed_clear() {
    sched().missed.clear();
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
    let at = Utc::now() + chrono::Duration::minutes(minutes as i64);
    s.snoozes.push((at, dto));
    s.snoozes_dirty = true;
    persist_snoozes(&mut s);
}

/// When each pending snooze will ring (epoch ms), so the quit guard can warn about them too.
#[tauri::command]
pub fn alarms_snoozed() -> Vec<i64> {
    sched().snoozes.iter().map(|(at, _)| at.timestamp_millis()).collect()
}

#[tauri::command]
pub fn alarm_dismiss(id: String) {
    let mut s = sched();
    stop_if_ringing(&mut s, &id);
    let before = s.snoozes.len();
    s.snoozes.retain(|(_, a)| a.id != id);
    if s.snoozes.len() != before {
        s.snoozes_dirty = true;
        persist_snoozes(&mut s);
    }
}

#[tauri::command]
pub fn sound_play(source: String, looped: bool) {
    let mut s = sched();
    if looped {
        // The frontend loops the next queued alarm after one is dismissed.
        s.ringing = Some(String::new());
    }
    // A one-shot (preview, focus chime) mixes over a ringing alarm instead of replacing it, so the
    // ringing state is left alone.
    audio::play(&source, looped);
}

#[tauri::command]
pub fn sound_stop() {
    sched().ringing = None;
    audio::stop();
}

#[tauri::command]
pub async fn sound_import(app: AppHandle, src_path: String) -> Result<ImportedSound, String> {
    tauri::async_runtime::spawn_blocking(move || import_sound(&app, &src_path))
        .await
        .map_err(|e| format!("Couldn't import the sound: {e}"))?
}

fn import_sound(app: &AppHandle, src_path: &str) -> Result<ImportedSound, String> {
    let src = Path::new(src_path);
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .ok_or_else(|| "The file has no extension.".to_string())?;
    if !SOUND_EXTS.contains(&ext.as_str()) {
        return Err(format!("Unsupported sound format .{ext}. Use mp3, wav, ogg or flac."));
    }
    // No network shares or \\?\ device paths, and no symlinks (symlink_metadata doesn't follow them).
    if src_path.starts_with("\\\\") || src_path.starts_with("//") {
        return Err("Pick a sound file on this computer.".into());
    }
    let meta = std::fs::symlink_metadata(src).map_err(|_| "The selected file doesn't exist.".to_string())?;
    if !meta.is_file() {
        return Err("The selected file doesn't exist.".into());
    }
    if meta.len() > MAX_SOUND_BYTES {
        return Err(format!(
            "That file is {} MB. Sounds can be at most {} MB.",
            meta.len().div_ceil(1024 * 1024),
            MAX_SOUND_BYTES / (1024 * 1024)
        ));
    }
    let name = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Custom sound").to_string();
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("sounds");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the sounds folder: {e}"))?;
    let dest = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
    std::fs::copy(src, &dest).map_err(|e| format!("Couldn't copy the sound: {e}"))?;
    Ok(ImportedSound { name, file_path: dest.to_string_lossy().into_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, LocalResult, NaiveDateTime};

    /// A US-style zone (UTC-5, UTC-4 in summer) so DST behaviour is testable on any machine.
    /// 2026: clocks jump 02:00 -> 03:00 on Mar 8 and fall back 02:00 -> 01:00 on Nov 1.
    #[derive(Clone, Copy, Debug)]
    struct TestTz;

    fn spring() -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 3, 8).unwrap().and_hms_opt(7, 0, 0).unwrap() // UTC
    }
    fn fall() -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 11, 1).unwrap().and_hms_opt(6, 0, 0).unwrap() // UTC
    }
    fn off(h: i32) -> FixedOffset {
        FixedOffset::east_opt(h * 3600).unwrap()
    }

    impl TimeZone for TestTz {
        type Offset = FixedOffset;
        fn from_offset(_: &FixedOffset) -> Self {
            TestTz
        }
        fn offset_from_local_date(&self, _: &NaiveDate) -> LocalResult<FixedOffset> {
            LocalResult::Single(off(-5))
        }
        fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> LocalResult<FixedOffset> {
            let valid: Vec<FixedOffset> = [off(-4), off(-5)]
                .into_iter()
                .filter(|o| self.offset_from_utc_datetime(&(*local - *o)) == *o)
                .collect();
            match valid.as_slice() {
                [] => LocalResult::None,
                [o] => LocalResult::Single(*o),
                [a, b] => LocalResult::Ambiguous(*a, *b), // -4 first: the earlier instant
                _ => unreachable!(),
            }
        }
        fn offset_from_utc_date(&self, _: &NaiveDate) -> FixedOffset {
            off(-5)
        }
        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> FixedOffset {
            if *utc >= spring() && *utc < fall() { off(-4) } else { off(-5) }
        }
    }

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> DateTime<TestTz> {
        TestTz.with_ymd_and_hms(y, mo, d, h, mi, s).earliest().unwrap()
    }

    fn daily(id: &str, time: &str) -> AlarmDto {
        AlarmDto {
            id: id.into(),
            time: time.into(),
            label: String::new(),
            repeat_days: (0..7).collect(),
            date: None,
            sound: "builtin:noir".into(),
            snooze_min: 9,
            enabled: true,
        }
    }

    fn sched_with(alarms: Vec<AlarmDto>, last: DateTime<TestTz>) -> Sched {
        let mut s = Sched::default();
        s.sync(alarms);
        s.last_tick = Some(last.with_timezone(&Utc));
        s
    }

    fn ids(v: Vec<AlarmDto>) -> Vec<String> {
        v.into_iter().map(|a| a.id).collect()
    }

    #[test]
    fn fires_on_the_minute() {
        let mut s = sched_with(vec![daily("a", "07:00")], at(2026, 6, 1, 6, 59, 59));
        assert_eq!(ids(s.collect(at(2026, 6, 1, 7, 0, 0))), ["a"]);
        assert!(s.collect(at(2026, 6, 1, 7, 0, 1)).is_empty());
    }

    #[test]
    fn missed_minute_still_fires() {
        // The thread stalled from 06:58 to 07:03 (sleep): the 07:00 alarm rings on the next tick.
        let mut s = sched_with(vec![daily("a", "07:00")], at(2026, 6, 1, 6, 58, 0));
        assert_eq!(ids(s.collect(at(2026, 6, 1, 7, 3, 12))), ["a"]);
    }

    fn missed_ids(s: &Sched) -> Vec<String> {
        s.missed.iter().map(|m| m.alarm.id.clone()).collect()
    }

    #[test]
    fn long_sleep_reports_missed_instead_of_ringing() {
        // Asleep from 06:00 to 09:05: 07:00 is over 10 min late (missed); 09:00 is 5 min late and rings.
        let mut s = sched_with(vec![daily("a", "07:00"), daily("b", "09:00")], at(2026, 6, 1, 6, 0, 0));
        assert_eq!(ids(s.collect(at(2026, 6, 1, 9, 5, 0))), ["b"]);
        assert_eq!(missed_ids(&s), ["a"]);
        assert_eq!(s.unannounced.len(), 1);
        assert_eq!(s.missed[0].at_ms, at(2026, 6, 1, 7, 0, 0).timestamp_millis());
    }

    #[test]
    fn eleven_minutes_late_is_missed() {
        let mut s = sched_with(vec![daily("a", "07:00")], at(2026, 6, 1, 6, 59, 0));
        assert!(s.collect(at(2026, 6, 1, 7, 11, 0)).is_empty());
        assert_eq!(missed_ids(&s), ["a"]);
        // No second report on the next tick, and tomorrow's occurrence rings as usual.
        assert!(s.collect(at(2026, 6, 1, 7, 11, 1)).is_empty());
        assert_eq!(s.missed.len(), 1);
        assert_eq!(ids(s.collect(at(2026, 6, 2, 7, 0, 0))), ["a"]);
    }

    #[test]
    fn alarms_while_closed_are_missed_not_rung() {
        // Noir last ran at 05:00 and launched at 07:03. 07:00 passed while closed: missed, never rung.
        let launch = at(2026, 6, 1, 7, 3, 0);
        let mut s = sched_with(vec![daily("a", "07:00"), daily("b", "08:00")], launch);
        s.closed_gap = Some((at(2026, 6, 1, 5, 0, 0).with_timezone(&Utc), launch.with_timezone(&Utc)));
        assert!(s.collect(at(2026, 6, 1, 7, 3, 1)).is_empty());
        assert_eq!(missed_ids(&s), ["a"]);
        // The recurring alarm keeps its schedule: today's 08:00 and tomorrow's 07:00 ring.
        assert_eq!(ids(s.collect(at(2026, 6, 1, 8, 0, 0))), ["b"]);
        s.last_tick = Some(at(2026, 6, 2, 6, 59, 59).with_timezone(&Utc));
        assert_eq!(ids(s.collect(at(2026, 6, 2, 7, 0, 0))), ["a"]);
        assert_eq!(s.missed.len(), 1);
    }

    #[test]
    fn closed_gap_only_looks_back_12h() {
        let launch = at(2026, 6, 2, 9, 0, 0);
        let mut s = sched_with(vec![daily("a", "07:00"), daily("b", "20:00")], launch);
        s.closed_gap = Some((at(2026, 5, 30, 0, 0, 0).with_timezone(&Utc), launch.with_timezone(&Utc)));
        assert!(s.collect(launch).is_empty());
        // Only 07:00 today is within 12h; yesterday's 20:00 (13h ago) and older aren't reported.
        assert_eq!(missed_ids(&s), ["a"]);
    }

    #[test]
    fn snooze_due_while_closed_is_missed() {
        let launch = at(2026, 6, 1, 7, 3, 0);
        let mut s = sched_with(vec![], launch);
        s.closed_gap = Some((at(2026, 6, 1, 6, 0, 0).with_timezone(&Utc), launch.with_timezone(&Utc)));
        s.snoozes.push((at(2026, 6, 1, 7, 1, 0).with_timezone(&Utc), daily("a", "06:52")));
        assert!(s.collect(at(2026, 6, 1, 7, 3, 1)).is_empty());
        assert_eq!(missed_ids(&s), ["a"]);
    }

    #[test]
    fn dedupe_occurrence() {
        let mut s = sched_with(vec![daily("a", "07:00")], at(2026, 6, 1, 6, 59, 0));
        assert_eq!(ids(s.collect(at(2026, 6, 1, 7, 0, 5))), ["a"]);
        // Clock stepped back a little (NTP): the same occurrence doesn't ring again.
        assert!(s.collect(at(2026, 6, 1, 6, 59, 50)).is_empty());
        assert!(s.collect(at(2026, 6, 1, 7, 0, 10)).is_empty());
        // Tomorrow's occurrence does ring.
        s.last_tick = Some(at(2026, 6, 2, 6, 59, 59).with_timezone(&Utc));
        assert_eq!(ids(s.collect(at(2026, 6, 2, 7, 0, 0))), ["a"]);
    }

    #[test]
    fn across_midnight() {
        let mut s = sched_with(vec![daily("a", "00:00"), daily("b", "23:59")], at(2026, 6, 1, 23, 58, 30));
        // Oldest occurrence first.
        assert_eq!(ids(s.collect(at(2026, 6, 2, 0, 0, 30))), ["b", "a"]);
    }

    #[test]
    fn spring_forward_gap_fires_at_next_valid_minute() {
        // 02:30 doesn't exist on Mar 8; the alarm rings at 03:00.
        let mut s = sched_with(vec![daily("a", "02:30")], at(2026, 3, 8, 1, 59, 59));
        assert!(s.collect(at(2026, 3, 8, 1, 59, 59)).is_empty());
        assert_eq!(ids(s.collect(at(2026, 3, 8, 3, 0, 0))), ["a"]);
        assert!(s.collect(at(2026, 3, 8, 3, 1, 0)).is_empty());
    }

    #[test]
    fn fall_back_fires_once() {
        let first = at(2026, 11, 1, 1, 30, 0); // the earlier 01:30 (UTC-4)
        let mut s = sched_with(vec![daily("a", "01:30")], first - chrono::Duration::seconds(1));
        assert_eq!(ids(s.collect(first)), ["a"]);
        // An hour later the wall clock reads 01:30 again (UTC-5): no second ring.
        let mut t = first;
        for _ in 0..90 {
            t = t + chrono::Duration::minutes(1);
            assert!(s.collect(t).is_empty());
        }
    }

    #[test]
    fn one_off_alarm_only_on_its_date() {
        let mut a = daily("a", "07:00");
        a.repeat_days.clear();
        a.date = Some("2026-06-02".into());
        let mut s = sched_with(vec![a], at(2026, 6, 1, 6, 59, 0));
        assert!(s.collect(at(2026, 6, 1, 7, 0, 0)).is_empty());
        s.last_tick = Some(at(2026, 6, 2, 6, 59, 0).with_timezone(&Utc));
        assert_eq!(ids(s.collect(at(2026, 6, 2, 7, 0, 0))), ["a"]);
    }

    #[test]
    fn nothing_fires_before_first_sync() {
        let mut s = Sched { last_tick: Some(at(2026, 6, 1, 6, 59, 0).with_timezone(&Utc)), ..Default::default() };
        s.alarms = vec![daily("a", "07:00")];
        assert!(s.collect(at(2026, 6, 1, 7, 0, 0)).is_empty());
        // The window didn't advance, so the alarm rings once the list arrives.
        s.sync(vec![daily("a", "07:00")]);
        assert_eq!(ids(s.collect(at(2026, 6, 1, 7, 0, 3))), ["a"]);
    }

    #[test]
    fn snoozes_fire_and_stale_ones_drop() {
        let now = at(2026, 6, 1, 12, 0, 0);
        let mut s = sched_with(vec![], now - chrono::Duration::seconds(1));
        s.snoozes.push((now.with_timezone(&Utc), daily("a", "11:51")));
        s.snoozes.push(((now - chrono::Duration::hours(3)).with_timezone(&Utc), daily("b", "08:00")));
        assert_eq!(ids(s.collect(now)), ["a"]);
        assert!(s.snoozes.is_empty());
        assert_eq!(missed_ids(&s), ["b"]);
    }

    #[test]
    fn sync_cancels_snoozes_of_disabled_or_changed_alarms() {
        let later = Utc::now() + chrono::Duration::minutes(9);
        let mut once = daily("once", "07:00");
        once.repeat_days.clear();
        let mut s = Sched::default();
        s.snoozes = vec![
            (later, daily("kept", "07:00")),
            (later, daily("disabled", "07:00")),
            (later, daily("retimed", "07:00")),
            (later, daily("resound", "07:00")),
            (later, once),
        ];
        let mut resound = daily("resound", "07:00");
        resound.sound = "builtin:soft".into();
        let mut kept = daily("kept", "07:00");
        kept.label = "renamed".into();
        s.sync(vec![kept, daily("retimed", "07:05"), resound]);
        let left: Vec<_> = s.snoozes.iter().map(|(_, a)| (a.id.as_str(), a.label.as_str())).collect();
        assert_eq!(left, [("kept", "renamed"), ("once", "")]);
        assert!(s.snoozes_dirty);
    }
}
