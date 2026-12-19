/**
 * Lofi UI sounds, synthesized with the Web Audio API (no audio files). Off by default.
 * Settings: "sfx.enabled" (bool, default false) and "sfx.volume" (0..1, default 0.5).
 * Every voice has a soft attack (no clicks), runs through a gentle tape-style saturator and a
 * low-pass, and sits well below alarm loudness. The AudioContext is created on first use.
 */
import { useEffect, useSyncExternalStore } from "react";
import { getSetting, setSetting } from "./settings";

export type SfxName = "tick" | "chime" | "pop" | "whoosh";

const ENABLED_KEY = "sfx.enabled";
const VOLUME_KEY = "sfx.volume";

let enabled = false;
let volume = 0.5;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  loading ??= Promise.all([getSetting(ENABLED_KEY, false), getSetting(VOLUME_KEY, 0.5)])
    .then(([e, v]) => {
      enabled = e === true;
      volume = typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;
      emit();
    })
    .catch(console.error);
  return loading;
}
// Start loading early so the first completed task already knows the setting.
if (typeof window !== "undefined") queueMicrotask(() => { load(); });

function subscribe(f: () => void) { load(); subs.add(f); return () => { subs.delete(f); }; }

export function isSfxEnabled() { return enabled; }
export function setSfxEnabled(v: boolean) { enabled = v; emit(); setSetting(ENABLED_KEY, v).catch(console.error); }
export function setSfxVolume(v: number) {
  volume = Math.min(1, Math.max(0, v));
  emit();
  if (master && ctx) master.gain.setTargetAtTime(volume * MASTER, ctx.currentTime, 0.02);
  setSetting(VOLUME_KEY, volume).catch(console.error);
}

export function useSfxEnabled() { useEffect(() => { load(); }, []); return useSyncExternalStore(subscribe, () => enabled); }
export function useSfxVolume() { useEffect(() => { load(); }, []); return useSyncExternalStore(subscribe, () => volume); }

/* ---------------- engine ---------------- */

/** Headroom: full slider volume is still quiet. */
const MASTER = 0.35;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let bus: AudioNode | null = null;
let noise: AudioBuffer | null = null;

function engine(): { ac: AudioContext; out: AudioNode } | null {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = volume * MASTER;
    // Warmth: soft tanh saturation, then roll off the top end.
    const shaper = ctx.createWaveShaper();
    const n = 1024, curve = new Float32Array(n), k = 1.6;
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
    shaper.curve = curve;
    shaper.oversample = "2x";
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 3200; lp.Q.value = 0.5;
    shaper.connect(lp).connect(master).connect(ctx.destination);
    bus = shaper;
    // One second of pink-ish noise for vinyl tails and whooshes.
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < d.length; i++) { b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); d[i] = b * 4; }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return { ac: ctx, out: bus! };
}

/** Gain envelope: linear attack (no click), exponential decay to silence. */
function env(ac: AudioContext, t: number, peak: number, attack: number, decay: number): GainNode {
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}

function lowpass(ac: AudioContext, freq: number, q = 0.7): BiquadFilterNode {
  const f = ac.createBiquadFilter();
  f.type = "lowpass"; f.frequency.value = freq; f.Q.value = q;
  return f;
}

function osc(ac: AudioContext, type: OscillatorType, freq: number, t: number, stop: number, detune = 0): OscillatorNode {
  const o = ac.createOscillator();
  o.type = type; o.frequency.setValueAtTime(freq, t); o.detune.value = detune;
  o.start(t); o.stop(stop);
  return o;
}

/** A whisper of filtered noise, like a needle on vinyl. */
function vinyl(ac: AudioContext, out: AudioNode, t: number, peak: number, length: number) {
  const src = ac.createBufferSource();
  src.buffer = noise; src.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass"; bp.frequency.value = 2400; bp.Q.value = 0.8;
  src.connect(bp).connect(env(ac, t, peak, 0.01, length)).connect(out);
  src.start(t, Math.random() * 0.5); src.stop(t + length + 0.05);
}

function tick(ac: AudioContext, out: AudioNode) {
  const t = ac.currentTime + 0.005;
  const o = osc(ac, "triangle", 784, t, t + 0.3);
  o.frequency.exponentialRampToValueAtTime(740, t + 0.12);
  const s = osc(ac, "sine", 1568, t, t + 0.2);
  const sg = ac.createGain(); sg.gain.value = 0.18;
  const lp = lowpass(ac, 1500);
  const e = env(ac, t, 0.55, 0.004, 0.2);
  o.connect(lp); s.connect(sg).connect(lp);
  lp.connect(e).connect(out);
  vinyl(ac, out, t, 0.03, 0.22);
}

function chime(ac: AudioContext, out: AudioNode) {
  const t0 = ac.currentTime + 0.01;
  // Slow tape wow on both notes.
  const wow = ac.createOscillator(); wow.frequency.value = 0.7;
  const wowDepth = ac.createGain(); wowDepth.gain.value = 6; // cents
  wow.connect(wowDepth); wow.start(t0); wow.stop(t0 + 2.6);
  // A4 → E5, a soft fifth up.
  [[440, 0], [659.25, 0.22]].forEach(([f, dt]) => {
    const t = t0 + dt;
    const lp = lowpass(ac, 1800);
    const e = env(ac, t, 0.4, 0.012, 1.7);
    const body = osc(ac, "sine", f, t, t + 2);
    const tine = osc(ac, "sine", f * 2, t, t + 2, 7);
    const tineEnv = env(ac, t, 0.16, 0.006, 0.5);
    const warm = osc(ac, "triangle", f, t, t + 2, -5);
    const warmG = ac.createGain(); warmG.gain.value = 0.25;
    [body, tine, warm].forEach((o) => wowDepth.connect(o.detune));
    body.connect(lp); tine.connect(tineEnv).connect(lp); warm.connect(warmG).connect(lp);
    lp.connect(e).connect(out);
  });
  vinyl(ac, out, t0, 0.025, 1.2);
}

function pop(ac: AudioContext, out: AudioNode) {
  const t = ac.currentTime + 0.005;
  const o = osc(ac, "sine", 620, t, t + 0.2);
  o.frequency.exponentialRampToValueAtTime(380, t + 0.08);
  o.connect(lowpass(ac, 2000)).connect(env(ac, t, 0.45, 0.005, 0.11)).connect(out);
}

function whoosh(ac: AudioContext, out: AudioNode) {
  const t = ac.currentTime + 0.005;
  const src = ac.createBufferSource();
  src.buffer = noise; src.loop = true;
  const bp = ac.createBiquadFilter();
  bp.type = "bandpass"; bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(1400, t);
  bp.frequency.exponentialRampToValueAtTime(350, t + 0.3);
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.18, t + 0.07);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
  src.connect(bp).connect(g).connect(out);
  src.start(t, Math.random() * 0.5); src.stop(t + 0.4);
}

const VOICES: Record<SfxName, (ac: AudioContext, out: AudioNode) => void> = { tick, chime, pop, whoosh };

/** Play a UI sound if "UI sounds" is on. `force` plays regardless (Settings previews). */
export function sfx(name: SfxName, { force = false }: { force?: boolean } = {}) {
  if (!enabled && !force) return;
  try {
    const e = engine();
    if (e) VOICES[name](e.ac, e.out);
  } catch (err) { console.error("sfx", err); }
}
