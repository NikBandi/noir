//! Audio playback on a dedicated thread. The rodio output sink is not `Send`, so it lives on its own
//! thread and is driven through a channel. Built-in sounds ("builtin:noir|soft|pulse") are synthesized;
//! anything else is treated as a file path (mp3 / wav / ogg / flac).
use std::f32::consts::TAU;
use std::fs::File;
use std::io::BufReader;
use std::num::NonZero;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use rodio::buffer::SamplesBuffer;
use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink, Player, Source};

const SR: u32 = 48_000;
/// Peak level of synthesized sounds; leaves headroom and keeps them gentle.
const LEVEL: f32 = 0.32;

enum AudioCmd {
    Play { source: String, looped: bool },
    Stop,
}

static AUDIO: Mutex<Option<Sender<AudioCmd>>> = Mutex::new(None);
/// Set by the output stream's error callback (device unplugged / changed); the sink is reopened.
static SINK_BROKEN: AtomicBool = AtomicBool::new(false);

fn audio_lock() -> MutexGuard<'static, Option<Sender<AudioCmd>>> {
    AUDIO.lock().unwrap_or_else(|e| e.into_inner())
}

fn spawn_thread() -> Option<Sender<AudioCmd>> {
    let (tx, rx) = channel();
    match std::thread::Builder::new().name("noir-audio".into()).spawn(move || audio_thread(rx)) {
        Ok(_) => Some(tx),
        Err(e) => {
            eprintln!("[noir] failed to start audio thread: {e}");
            None
        }
    }
}

/// Sends a command to the audio thread, (re)starting it if it isn't running.
fn send(cmd: AudioCmd) {
    let mut guard = audio_lock();
    let cmd = match guard.as_ref() {
        Some(tx) => match tx.send(cmd) {
            Ok(()) => return,
            Err(e) => e.0, // thread is gone: restart it below
        },
        None => cmd,
    };
    *guard = spawn_thread();
    if let Some(tx) = guard.as_ref() {
        let _ = tx.send(cmd);
    }
}

/// Start the audio thread eagerly (optional; it is also started lazily on first use).
pub fn init() {
    let mut guard = audio_lock();
    if guard.is_none() {
        *guard = spawn_thread();
    }
}

pub fn play(source: &str, looped: bool) {
    send(AudioCmd::Play { source: source.to_string(), looped });
}

pub fn stop() {
    send(AudioCmd::Stop);
}

fn open_sink() -> Option<MixerDeviceSink> {
    SINK_BROKEN.store(false, Ordering::SeqCst);
    let opened = DeviceSinkBuilder::from_default_device()
        .map(|b| {
            b.with_error_callback(|e| {
                eprintln!("[noir] audio stream error: {e}");
                SINK_BROKEN.store(true, Ordering::SeqCst);
            })
        })
        .and_then(|b| b.open_stream())
        .or_else(|_| DeviceSinkBuilder::open_default_sink());
    match opened {
        Ok(mut s) => {
            s.log_on_drop(false);
            Some(s)
        }
        Err(e) => {
            eprintln!("[noir] no audio output device: {e}");
            None
        }
    }
}

/// State owned by the audio thread. The looping alarm and one-shot sounds (previews, the focus chime)
/// play on separate players so a chime can mix over a ringing alarm instead of silencing it.
#[derive(Default)]
struct Out {
    sink: Option<MixerDeviceSink>,
    /// The looping alarm sound and its source (to restart it on a new device).
    alarm: Option<(Player, String)>,
    oneshot: Option<Player>,
}

impl Out {
    fn stop_all(&mut self) {
        if let Some((p, _)) = self.alarm.take() {
            p.stop();
        }
        if let Some(p) = self.oneshot.take() {
            p.stop();
        }
    }

    fn handle(&mut self, cmd: AudioCmd) {
        match cmd {
            AudioCmd::Stop => self.stop_all(),
            AudioCmd::Play { source, looped: true } => {
                self.stop_all();
                // A fresh sink for every alarm: follows the current default device after a change/unplug.
                self.sink = None;
                self.start_alarm(source);
            }
            AudioCmd::Play { source, looped: false } => {
                if let Some(p) = self.oneshot.take() {
                    p.stop();
                }
                if self.alarm.is_none() {
                    // Nothing else on the sink: reopen it so the sound follows the current default device.
                    self.sink = None;
                }
                if self.sink.is_none() || SINK_BROKEN.load(Ordering::SeqCst) {
                    self.sink = open_sink();
                }
                let Some(s) = self.sink.as_ref() else { return };
                let p = Player::connect_new(s.mixer());
                if let Err(e) = append_source(&p, &source, false) {
                    eprintln!("[noir] cannot play {source}: {e}; falling back to builtin:noir");
                    let _ = append_source(&p, "builtin:noir", false);
                }
                self.oneshot = Some(p);
            }
        }
    }

    fn start_alarm(&mut self, source: String) {
        if self.sink.is_none() || SINK_BROKEN.load(Ordering::SeqCst) {
            self.sink = open_sink();
        }
        let Some(s) = self.sink.as_ref() else { return };
        let p = Player::connect_new(s.mixer());
        if let Err(e) = append_source(&p, &source, true) {
            eprintln!("[noir] cannot play {source}: {e}; falling back to builtin:noir");
            let _ = append_source(&p, "builtin:noir", true);
        }
        self.alarm = Some((p, source));
    }

    /// The output device failed while an alarm was ringing: reopen and restart the alarm.
    fn recover(&mut self) {
        if !SINK_BROKEN.load(Ordering::SeqCst) {
            return;
        }
        if let Some((p, source)) = self.alarm.take() {
            p.stop();
            if let Some(o) = self.oneshot.take() {
                o.stop();
            }
            self.sink = None;
            self.start_alarm(source);
        }
    }
}

fn audio_thread(rx: Receiver<AudioCmd>) {
    let mut out = Out::default();
    loop {
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(cmd) => {
                // Contain a panic in a decoder so one bad file doesn't kill playback for good.
                // (Release builds use panic = "abort", where this is moot; errors are returned instead.)
                if catch_unwind(AssertUnwindSafe(|| out.handle(cmd))).is_err() {
                    eprintln!("[noir] audio command panicked; resetting output");
                    out = Out::default();
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if catch_unwind(AssertUnwindSafe(|| out.recover())).is_err() {
                    out = Out::default();
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// Canonical app-data `sounds` folder. Custom sounds play only from inside it (imports are copied there),
/// so a crafted path (UNC share, arbitrary file) is never opened.
static SOUNDS_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_sounds_dir(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(c) = dir.canonicalize() {
        let _ = SOUNDS_DIR.set(c);
    }
}

fn open_decoder(source: &str) -> Result<Decoder<BufReader<File>>, String> {
    let dir = SOUNDS_DIR.get().ok_or("no sounds folder")?;
    let path = std::path::Path::new(source).canonicalize().map_err(|e| e.to_string())?;
    if !path.starts_with(dir) {
        return Err("not an imported sound".into());
    }
    let file = File::open(&path).map_err(|e| e.to_string())?;
    Decoder::try_from(BufReader::new(file)).map_err(|e| e.to_string())
}

fn append_source(p: &Player, source: &str, looped: bool) -> Result<(), String> {
    if let Some(name) = source.strip_prefix("builtin:") {
        let buf = synth(name, looped);
        if looped {
            p.append(buf.repeat_infinite());
        } else {
            p.append(buf);
        }
        return Ok(());
    }
    // Probe with a throwaway decoder: a file that decodes to nothing would loop silently (and spin).
    if open_decoder(source)?.next().is_none() {
        return Err("the file contains no audio".into());
    }
    let dec = open_decoder(source)?;
    if looped {
        // A gentle fade-in so a loud file doesn't jump out at full volume.
        p.append(dec.repeat_infinite().fade_in(Duration::from_millis(1500)));
    } else {
        p.append(dec);
    }
    Ok(())
}

// ---------------------------------------------------------------- synthesis

/// Adds a bell-like note into `buf` starting at `start` seconds.
/// `partials` are (frequency ratio, amplitude, decay-time multiplier).
fn add_note(buf: &mut [f32], start: f32, freq: f32, attack: f32, decay: f32, len: f32, gain: f32, partials: &[(f32, f32, f32)]) {
    let s0 = (start * SR as f32) as usize;
    let n = (len * SR as f32) as usize;
    let release = 0.04_f32; // final fade to exact zero: no click at the tail
    for i in 0..n {
        let idx = s0 + i;
        if idx >= buf.len() {
            break;
        }
        let t = i as f32 / SR as f32;
        // Raised-cosine attack: smooth from silence, no click at the onset.
        let a = if t < attack { 0.5 - 0.5 * (std::f32::consts::PI * t / attack).cos() } else { 1.0 };
        let r = if t > len - release { ((len - t) / release).clamp(0.0, 1.0) } else { 1.0 };
        let mut v = 0.0;
        for &(ratio, amp, dmul) in partials {
            let env = (-(t / (decay * dmul))).exp();
            v += amp * env * (TAU * freq * ratio * t).sin();
        }
        buf[idx] += gain * a * r * v;
    }
}

fn normalize(buf: &mut [f32]) {
    let peak = buf.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    if peak > 0.0 {
        let k = LEVEL / peak;
        buf.iter_mut().for_each(|v| *v *= k);
    }
}

/// Synthesizes a built-in sound. When `looped`, trailing silence is included so repeats breathe.
fn synth(name: &str, looped: bool) -> SamplesBuffer {
    let (body, gap) = match name {
        "soft" => (3.2, 1.6),
        "pulse" => (0.72, 0.9),
        _ => (2.0, 1.2),
    };
    let total = if looped { body + gap } else { body };
    let mut buf = vec![0.0_f32; (total * SR as f32) as usize];
    match name {
        "soft" => {
            // A single, warm sine bell: C5 with a faint octave and a slightly inharmonic shimmer.
            let partials = [(1.0, 1.0, 1.0), (2.0, 0.18, 0.45), (2.76, 0.05, 0.25)];
            add_note(&mut buf, 0.0, 523.25, 0.03, 1.1, 3.2, 1.0, &partials);
        }
        "pulse" => {
            // Four short, rounded beeps.
            let partials = [(1.0, 1.0, 1.0), (2.0, 0.08, 1.0)];
            for k in 0..4 {
                add_note(&mut buf, k as f32 * 0.18, 880.0, 0.008, 0.5, 0.1, 1.0, &partials);
            }
        }
        _ => {
            // Noir: a clean two-note chime, E6 then B5 (a falling fourth).
            let partials = [(1.0, 1.0, 1.0), (2.0, 0.22, 0.5), (3.0, 0.06, 0.3)];
            add_note(&mut buf, 0.0, 1318.51, 0.006, 0.45, 1.2, 0.9, &partials);
            add_note(&mut buf, 0.32, 987.77, 0.006, 0.55, 1.68, 1.0, &partials);
        }
    }
    normalize(&mut buf);
    let one = NonZero::new(1u16).expect("non-zero");
    let sr = NonZero::new(SR).expect("non-zero");
    SamplesBuffer::new(one, sr, buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_are_clean() {
        for name in ["noir", "soft", "pulse"] {
            for looped in [false, true] {
                let v: Vec<f32> = synth(name, looped).collect();
                assert!(!v.is_empty());
                assert!(v.iter().all(|x| x.is_finite() && x.abs() <= LEVEL + 1e-4), "{name} clips");
                // Starts and ends at silence: no click at the onset or at the loop seam.
                assert!(v[0].abs() < 1e-3 && v[v.len() - 1].abs() < 1e-3, "{name} clicks");
                // No sample-to-sample jumps larger than a smooth waveform would make.
                let max_step = v.windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f32::max);
                assert!(max_step < 0.2, "{name} has a discontinuity: {max_step}");
            }
        }
    }
}
