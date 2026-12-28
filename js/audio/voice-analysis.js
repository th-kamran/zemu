// Voice studio analysis: what a short recording of the user's own voice
// tells us, measured in the browser with our own code (no model, nothing
// uploaded). It gives a pitch track (YIN), the comfortable range, a rough
// formant estimate (LPC), a spectral tilt and a level check.
//
// This is "voice matching", not cloning: the built-in singer is moved into
// the user's range and its vowel resonances are scaled toward theirs. It
// does not make the built-in voice sound like the person.

import { midiToFreq, NOTE_NAMES } from '../core/theory.js';

export { fitRange } from '../core/voice-fit.js';

export const ANALYSIS_RATE = 16000;
export const F0_MIN = 65;
export const F0_MAX = 1000;
export const MIN_SECONDS = 6; // shorter takes can't be saved
export const GOOD_SECONDS = 15; // shorter takes get a warning
export const MAX_SECONDS = 30; // recording stops here (Seed-VC takes 1–30 s)

// The built-in singer's vowel tables (js/audio/vocals.js) averaged over its
// five vowels: what the formant scale is measured against.
export const BASE_FORMANTS = { male: [490, 1386], female: [552, 1642] };
// Below this median pitch the profile uses the lower (male) formant set.
export const LOW_VOICE_HZ = 165;

export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export function noteName(m) {
  const r = Math.round(m);
  const name = NOTE_NAMES[((r % 12) + 12) % 12];
  return `${name}${Math.floor(r / 12) - 1}`;
}

// ---------- resampling ----------
// Low-pass (windowed sinc) then cubic interpolation down to `srOut`.
export function downsample(x, srIn, srOut = ANALYSIS_RATE) {
  if (srIn <= srOut) return Float32Array.from(x);
  const ratio = srIn / srOut;
  const cutoff = 0.45 / ratio; // cycles per input sample
  const half = 16;
  const taps = new Float32Array(half * 2 + 1);
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const s = i === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * i) / (Math.PI * i);
    const w = 0.42 + 0.5 * Math.cos((Math.PI * i) / half) + 0.08 * Math.cos((2 * Math.PI * i) / half);
    taps[i + half] = s * w; sum += s * w;
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  const n = x.length;
  const out = new Float32Array(Math.floor(n / ratio));
  for (let j = 0; j < out.length; j++) {
    const c = Math.round(j * ratio);
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const i = c + k;
      if (i >= 0 && i < n) acc += x[i] * taps[k + half];
    }
    out[j] = acc;
  }
  return out;
}

// ---------- pitch (YIN) ----------
// de Cheveigné & Kawahara's YIN: difference function, cumulative mean
// normalisation, absolute threshold, parabolic interpolation. Returns one
// value per hop: f0 in Hz (0 = unvoiced) and the frame's RMS.
export function yinTrack(x, sr, { hop = 0.02, win = 0.04, fmin = F0_MIN, fmax = F0_MAX, threshold = 0.15, maxAperiodicity = 0.3 } = {}) {
  const W = Math.round(win * sr);
  const H = Math.max(1, Math.round(hop * sr));
  const tauMin = Math.max(2, Math.floor(sr / fmax));
  const tauMax = Math.min(W - 1, Math.ceil(sr / fmin));
  const frames = Math.max(0, Math.floor((x.length - W - tauMax) / H) + 1);
  const f0 = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const clarity = new Float32Array(frames);
  const d = new Float64Array(tauMax + 2);
  for (let fi = 0; fi < frames; fi++) {
    const s = fi * H;
    let e = 0;
    for (let j = 0; j < W; j++) e += x[s + j] * x[s + j];
    rms[fi] = Math.sqrt(e / W);
    if (rms[fi] < 1e-4) continue;
    for (let tau = 1; tau <= tauMax; tau++) {
      let acc = 0;
      for (let j = 0; j < W; j++) { const v = x[s + j] - x[s + j + tau]; acc += v * v; }
      d[tau] = acc;
    }
    // Cumulative mean normalised difference, in place from tau = 1.
    let run = 0;
    d[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; d[tau] = run > 0 ? (d[tau] * tau) / run : 1; }
    let best = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < threshold) {
        while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
        best = tau; break;
      }
    }
    if (best < 0) {
      // No dip under the threshold: the deepest one, if it is clear enough.
      let m = Infinity;
      for (let tau = tauMin; tau <= tauMax; tau++) if (d[tau] < m) { m = d[tau]; best = tau; }
      if (m > maxAperiodicity) { clarity[fi] = 1 - m; continue; }
    }
    clarity[fi] = 1 - d[best];
    let t = best;
    if (best > tauMin && best < tauMax) {
      const a = d[best - 1], b = d[best], c = d[best + 1];
      const den = a - 2 * b + c;
      if (den > 0) t = best + (0.5 * (a - c)) / den;
    }
    const f = sr / t;
    if (f >= fmin * 0.97 && f <= fmax * 1.03) f0[fi] = f;
  }
  return { f0, rms, clarity, hop: H / sr, frames };
}

// Median of 5 over voiced frames, which removes single-frame octave slips.
function smoothPitch(f0) {
  const out = new Float32Array(f0.length);
  for (let i = 0; i < f0.length; i++) {
    if (!f0[i]) continue;
    const w = [];
    for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < f0.length && f0[k]) w.push(f0[k]);
    w.sort((a, b) => a - b);
    out[i] = w[w.length >> 1];
  }
  return out;
}

export function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, (sorted.length - 1) * p));
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

// ---------- formants (LPC) ----------
function levinson(r, order) {
  const a = new Float64Array(order + 1);
  a[0] = 1;
  let err = r[0];
  if (err <= 0) return null;
  for (let i = 1; i <= order; i++) {
    let acc = r[i];
    for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
    const k = -acc / err;
    const prev = a.slice();
    for (let j = 1; j < i; j++) a[j] = prev[j] + k * prev[i - j];
    a[i] = k;
    err *= 1 - k * k;
    if (err <= 0) return null;
  }
  return a;
}

// Peaks of the LPC envelope of one frame, in Hz, low to high.
export function lpcPeaks(frame, sr, order = 14) {
  const n = frame.length;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pre = frame[i] - (i ? 0.97 * frame[i - 1] : 0);
    y[i] = pre * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  const r = new Float64Array(order + 1);
  for (let k = 0; k <= order; k++) { let acc = 0; for (let i = k; i < n; i++) acc += y[i] * y[i - k]; r[k] = acc; }
  r[0] *= 1.0001; // a little white noise keeps the solve stable
  const a = levinson(r, order);
  if (!a) return [];
  const step = 10, top = Math.min(4500, sr / 2 - 50);
  const env = [];
  for (let f = 100; f <= top; f += step) {
    const w = (2 * Math.PI * f) / sr;
    let re = 0, im = 0;
    for (let k = 0; k <= order; k++) { re += a[k] * Math.cos(w * k); im -= a[k] * Math.sin(w * k); }
    env.push(-10 * Math.log10(re * re + im * im + 1e-12));
  }
  const peaks = [];
  for (let i = 1; i < env.length - 1; i++) if (env[i] > env[i - 1] && env[i] >= env[i + 1]) peaks.push(100 + i * step);
  return peaks;
}

// Median first and second formants over voiced frames (at most 400 frames).
export function estimateFormants(x, sr, voicedStarts, frameLen = Math.round(0.03 * sr)) {
  const F1 = [], F2 = [];
  const every = Math.max(1, Math.floor(voicedStarts.length / 400));
  for (let i = 0; i < voicedStarts.length; i += every) {
    const s = voicedStarts[i];
    if (s + frameLen > x.length) continue;
    const peaks = lpcPeaks(x.subarray(s, s + frameLen), sr);
    const f1 = peaks.find((f) => f >= 220 && f <= 1000);
    if (!f1) continue;
    const f2 = peaks.find((f) => f >= Math.max(700, f1 + 250) && f <= 3000);
    F1.push(f1);
    if (f2) F2.push(f2);
  }
  F1.sort((a, b) => a - b); F2.sort((a, b) => a - b);
  return { f1: F1.length ? percentile(F1, 0.5) : NaN, f2: F2.length ? percentile(F2, 0.5) : NaN, frames: F1.length };
}

// ---------- the whole take ----------
// samples: mono Float32Array at sampleRate. Returns everything the profile
// keeps, plus `issues` ({ code, level: 'block' | 'warn', text }).
export function analyseTake(samples, sampleRate) {
  const duration = samples.length / sampleRate;
  // Levels on the original samples.
  let peak = 0, clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= 0.985) clipped++;
  }
  const x = downsample(samples, sampleRate, ANALYSIS_RATE);
  const sr = sampleRate > ANALYSIS_RATE ? ANALYSIS_RATE : sampleRate;
  const tr = yinTrack(x, sr);
  const loudest = tr.rms.reduce((m, v) => (v > m ? v : m), 0);
  const gate = Math.max(0.003, loudest * 0.06); // about -24 dB under the loudest frame
  let activeE = 0, active = 0;
  const raw = new Float32Array(tr.frames);
  for (let i = 0; i < tr.frames; i++) {
    if (tr.rms[i] < gate) continue;
    activeE += tr.rms[i] * tr.rms[i]; active++;
    raw[i] = tr.f0[i];
  }
  const f0 = smoothPitch(raw);
  const voicedStarts = [];
  const midis = [];
  for (let i = 0; i < f0.length; i++) if (f0[i]) { midis.push(hzToMidi(f0[i])); voicedStarts.push(Math.round(i * tr.hop * sr)); }
  midis.sort((a, b) => a - b);
  const voicedSeconds = midis.length * tr.hop;
  const activeRms = active ? Math.sqrt(activeE / active) : 0;
  const activeDb = activeRms > 0 ? 20 * Math.log10(activeRms) : -120;

  const out = {
    duration: round(duration, 2), sampleRate,
    peak: round(peak, 4), clippedFraction: round(clipped / Math.max(1, samples.length), 5),
    activeDb: round(activeDb, 1), voicedSeconds: round(voicedSeconds, 2),
    medianHz: NaN, medianMidi: NaN, lowMidi: NaN, highMidi: NaN, comfortLow: NaN, comfortHigh: NaN,
    f1: NaN, f2: NaN, tiltDb: NaN, base: 'female', formantScale: 1,
    issues: [],
  };
  if (midis.length >= 10) {
    out.medianMidi = round(percentile(midis, 0.5), 2);
    out.medianHz = round(midiToFreq(out.medianMidi), 1);
    out.lowMidi = round(percentile(midis, 0.05), 2);
    out.highMidi = round(percentile(midis, 0.95), 2);
    out.comfortLow = Math.round(percentile(midis, 0.1));
    out.comfortHigh = Math.round(percentile(midis, 0.9));
    out.base = out.medianHz < LOW_VOICE_HZ ? 'male' : 'female';
    const fm = estimateFormants(x, sr, voicedStarts);
    out.f1 = Math.round(fm.f1); out.f2 = Math.round(fm.f2);
    const [r1, r2] = BASE_FORMANTS[out.base];
    const s1 = Number.isFinite(fm.f1) ? fm.f1 / r1 : 1;
    const s2 = Number.isFinite(fm.f2) ? fm.f2 / r2 : s1;
    out.formantScale = round(clamp(Math.sqrt(s1 * s2), 0.85, 1.2), 3);
    out.tiltDb = round(spectralTilt(x, voicedStarts, Math.round(0.03 * sr)), 1);
  }
  const issue = (code, level, text) => out.issues.push({ code, level, text });
  if (duration < MIN_SECONDS) issue('short', 'block', `The take is only ${Math.round(duration)} seconds. Record at least ${MIN_SECONDS} seconds; 15 to 30 works best.`);
  else if (duration < GOOD_SECONDS) issue('short', 'warn', `The take is ${Math.round(duration)} seconds. 15 to 30 seconds gives a better range reading.`);
  if (peak < 0.01 || activeDb < -50) issue('silent', 'block', 'We could not hear a voice. Check that the right microphone is chosen and not muted.');
  else if (activeDb < -36) issue('quiet', 'warn', 'The take is quiet. Move closer to the microphone or raise its input level.');
  if (clipped / Math.max(1, samples.length) > 0.002) issue('clipped', 'warn', 'The take is distorted (too loud in places). Move back a little or lower the input level.');
  if (!out.issues.some((i) => i.code === 'silent') && (midis.length < 10 || voicedSeconds < 2.5)) issue('nopitch', 'block', 'There was not enough clear singing or speaking to measure your pitch. Sing the long "ah" notes from the script.');
  return out;
}

// Energy of the first difference over energy of the signal, in dB, on
// voiced frames: higher means a brighter voice. About -10 dB is balanced.
function spectralTilt(x, starts, len) {
  let e = 0, de = 0;
  for (const s of starts) {
    for (let i = Math.max(1, s); i < Math.min(x.length, s + len); i++) { e += x[i] * x[i]; const d = x[i] - x[i - 1]; de += d * d; }
  }
  return e > 0 ? 10 * Math.log10(de / e + 1e-12) : NaN;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, n) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : v);

export const isBlocking = (analysis) => !!analysis?.issues?.some((i) => i.level === 'block');

// Plain words for the profile page.
export function describeProfile(a) {
  if (!a || !Number.isFinite(a.medianMidi)) return [];
  const lines = [
    `Your comfortable range: ${noteName(a.comfortLow)} to ${noteName(a.comfortHigh)}`,
    `The middle of your voice: ${noteName(a.medianMidi)} (about ${Math.round(a.medianHz)} Hz)`,
    `Built-in voice used as the base: ${a.base === 'male' ? 'the lower (male) voice' : 'the higher (female) voice'}`,
  ];
  const pct = Math.round((a.formantScale - 1) * 100);
  lines.push(Math.abs(pct) < 2 ? 'Vowel resonances: close to the built-in voice'
    : `Vowel resonances: about ${Math.abs(pct)}% ${pct > 0 ? 'higher' : 'lower'} than the built-in voice, so it is tuned that way`);
  if (Number.isFinite(a.tiltDb)) lines.push(`Tone: ${a.tiltDb < -14 ? 'warm' : a.tiltDb > -7 ? 'bright' : 'balanced'}`);
  return lines;
}
