//! Audio playback on a dedicated thread. The rodio output sink is not `Send`, so it lives on its own
//! thread and is driven through a channel. Built-in sounds ("builtin:noir|soft|pulse") are synthesized;
//! anything else is treated as a file path (mp3 / wav / ogg / flac).
use std::f32::consts::TAU;
use std::fs::File;
use std::io::BufReader;
use std::num::NonZero;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::OnceLock;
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

static AUDIO: OnceLock<Sender<AudioCmd>> = OnceLock::new();

fn sender() -> &'static Sender<AudioCmd> {
    AUDIO.get_or_init(|| {
        let (tx, rx) = channel();
        let spawned = std::thread::Builder::new().name("noir-audio".into()).spawn(move || audio_thread(rx));
        if let Err(e) = spawned {
            eprintln!("[noir] failed to start audio thread: {e}");
        }
        tx
    })
}

/// Start the audio thread eagerly (optional; it is also started lazily on first use).
pub fn init() {
    let _ = sender();
}

pub fn play(source: &str, looped: bool) {
    let _ = sender().send(AudioCmd::Play { source: source.to_string(), looped });
}

pub fn stop() {
    let _ = sender().send(AudioCmd::Stop);
}

fn audio_thread(rx: Receiver<AudioCmd>) {
    let mut sink: Option<MixerDeviceSink> = None;
    let mut player: Option<Player> = None;
    while let Ok(cmd) = rx.recv() {
        if let Some(p) = player.take() {
            p.stop();
        }
        let AudioCmd::Play { source, looped } = cmd else { continue };
        if sink.is_none() {
            match DeviceSinkBuilder::open_default_sink() {
                Ok(mut s) => {
                    s.log_on_drop(false);
                    sink = Some(s);
                }
                Err(e) => {
                    eprintln!("[noir] no audio output device: {e}");
                    continue;
                }
            }
        }
        let Some(s) = sink.as_ref() else { continue };
        let p = Player::connect_new(s.mixer());
        match append_source(&p, &source, looped) {
            Ok(()) => player = Some(p),
            Err(e) => {
                eprintln!("[noir] cannot play {source}: {e}; falling back to builtin:noir");
                let _ = append_source(&p, "builtin:noir", looped);
                player = Some(p);
            }
        }
    }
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
    let file = File::open(source).map_err(|e| e.to_string())?;
    let dec = Decoder::try_from(BufReader::new(file)).map_err(|e| e.to_string())?;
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
