// Small signal tools for the "Clear words" voice: pitch tracking, pitch marks
// and TD-PSOLA (pitch-synchronous overlap-add), which moves a spoken
// syllable onto a sung note: it changes the pitch and the length at once,
// and keeps the vowel's colour (formants), because each grain is one
// glottal pulse copied as it is, only placed at a new spacing.
// Plain JS with no dependencies, so it also runs (and is tested) in Node.

export const FMIN = 65;
export const FMAX = 520;

// ---------- pitch tracking ----------
// Frames every `hop` seconds: rms (on the input), f0 in Hz (0 = unvoiced) and
// clarity (the normalised autocorrelation at the chosen lag, 0..1). The pitch
// search runs on a copy decimated to about 8 kHz, which is plenty for a
// speaking voice and keeps it fast.
export function analyse(x, sr, { hop = 0.01, fmin = FMIN, fmax = FMAX, voicedClarity = 0.5, floorDb = 40 } = {}) {
  const hopN = Math.max(1, Math.round(sr * hop));
  const frames = Math.max(0, Math.ceil(x.length / hopN));
  const rms = new Float32Array(frames);
  const f0 = new Float32Array(frames);
  const clarity = new Float32Array(frames);
  const win = hopN * 3;
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    const c = f * hopN + (hopN >> 1);
    const a = Math.max(0, c - (win >> 1)), b = Math.min(x.length, c + (win >> 1));
    let e = 0;
    for (let i = a; i < b; i++) e += x[i] * x[i];
    rms[f] = b > a ? Math.sqrt(e / (b - a)) : 0;
    if (rms[f] > peak) peak = rms[f];
  }
  const q = Math.max(1, Math.round(sr / 8000));
  const sy = sr / q;
  const y = new Float32Array(Math.floor(x.length / q));
  for (let i = 0; i < y.length; i++) { let s = 0; for (let j = 0; j < q; j++) s += x[i * q + j]; y[i] = s / q; }
  // Prefix sums of squares: each lag's energy term in O(1).
  const sq = new Float64Array(y.length + 1);
  for (let i = 0; i < y.length; i++) sq[i + 1] = sq[i] + y[i] * y[i];
  const minLag = Math.max(2, Math.floor(sy / fmax));
  const maxLag = Math.ceil(sy / fmin);
  const W = Math.round(0.03 * sy);
  const floor = peak * Math.pow(10, -floorDb / 20);
  const nc = new Float32Array(maxLag + 2);
  for (let f = 0; f < frames; f++) {
    if (rms[f] < floor || rms[f] === 0) continue;
    const c = Math.round((f * hopN + (hopN >> 1)) / q);
    const s0 = c - (W >> 1);
    // Near the end the search covers shorter lags only.
    if (s0 < 0 || s0 + W + minLag * 2 >= y.length) continue;
    const e0 = sq[s0 + W] - sq[s0];
    if (e0 <= 0) continue;
    let best = 0;
    const top = Math.min(maxLag, y.length - s0 - W - 1);
    for (let lag = minLag; lag <= top; lag++) {
      let r = 0;
      for (let i = 0; i < W; i++) r += y[s0 + i] * y[s0 + i + lag];
      const el = sq[s0 + lag + W] - sq[s0 + lag];
      const v = el > 0 ? r / Math.sqrt(e0 * el) : 0;
      nc[lag] = v;
      if (v > best) best = v;
    }
    if (best < voicedClarity) { clarity[f] = Math.max(0, best); continue; }
    // The shortest lag that is a local peak close to the best one: this
    // avoids picking twice the period (an octave too low).
    let pick = -1;
    for (let lag = minLag + 1; lag < top; lag++) {
      if (nc[lag] >= 0.88 * best && nc[lag] >= nc[lag - 1] && nc[lag] >= nc[lag + 1]) { pick = lag; break; }
    }
    if (pick < 0) continue;
    const a = nc[pick - 1], b = nc[pick], d = nc[pick + 1];
    const den = a - 2 * b + d;
    const off = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - d) / den)) : 0;
    f0[f] = sy / (pick + off);
    clarity[f] = b;
  }
  smoothF0(f0);
  return { hop: hopN, sr, frames, rms, f0, clarity, peak };
}

// Median of 5 over voiced frames, and octave jumps folded back.
function smoothF0(f0) {
  const src = f0.slice();
  for (let i = 0; i < f0.length; i++) {
    if (!src[i]) continue;
    const near = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(f0.length - 1, i + 2); j++) if (src[j]) near.push(src[j]);
    near.sort((a, b) => a - b);
    const med = near[near.length >> 1];
    let v = src[i];
    if (v > med * 1.7) v /= 2; else if (v < med / 1.7) v *= 2;
    f0[i] = v;
  }
}

// Median pitch (Hz) of a signal, or 0 when it has no voiced frames. Used by
// the tests, and handy for checks.
export function medianPitch(x, sr, opts) {
  const an = analyse(x, sr, opts);
  const v = [...an.f0].filter((f) => f > 0).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : 0;
}

// ---------- pitch marks ----------
// One mark per glottal pulse between sample `s` and `e`: { pos, period }.
// Each mark sits on the biggest positive peak near where the previous mark
// plus one period predicts it. Unvoiced frames borrow the nearest voiced pitch
// (or `fallbackHz`), so a mark list always covers the whole range.
export function pitchMarks(x, an, s, e, fallbackHz = 140) {
  const sr = an.sr;
  const periodAt = (i) => {
    const f = Math.min(an.frames - 1, Math.max(0, Math.floor(i / an.hop)));
    if (an.f0[f]) return sr / an.f0[f];
    for (let k = 1; k < 30; k++) {
      if (f - k >= 0 && an.f0[f - k]) return sr / an.f0[f - k];
      if (f + k < an.frames && an.f0[f + k]) return sr / an.f0[f + k];
    }
    return sr / fallbackHz;
  };
  const marks = [];
  let p = periodAt(s);
  let pos = peakIn(x, s, Math.min(e, s + Math.round(p)));
  while (pos < e) {
    p = periodAt(pos);
    marks.push({ pos, period: p });
    const pred = pos + p;
    if (pred >= e) break;
    const r = Math.max(1, Math.round(p * 0.25));
    let next = peakIn(x, Math.max(pos + Math.round(p * 0.6), Math.round(pred) - r), Math.min(e, Math.round(pred) + r + 1));
    if (next <= pos) next = Math.round(pred);
    pos = next;
  }
  if (!marks.length) marks.push({ pos: Math.max(s, Math.min(e - 1, (s + e) >> 1)), period: p });
  return marks;
}

function peakIn(x, a, b) {
  let best = a, v = -Infinity;
  for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) if (x[i] > v) { v = x[i]; best = i; }
  return best;
}

// ---------- PSOLA ----------
// Writes `outLen` samples into a new Float32Array: the region of `x` covered
// by `marks`, at the pitch `hzAt(tSeconds)` and stretched (or squeezed) by
// `timeMap(outSample) -> inputSample`. Each grain is two input periods long
// with a Hann window, centred on its mark.
export function psola(x, sr, marks, outLen, hzAt, timeMap) {
  const out = new Float32Array(Math.max(0, outLen | 0));
  if (!out.length || !marks.length) return out;
  const pos = marks.map((m) => m.pos);
  let t = 0;
  let guard = 0;
  while (t < out.length && guard++ < 1e6) {
    const tin = timeMap(t);
    const k = nearest(pos, tin);
    const m = marks[k];
    const H = Math.max(2, Math.min(Math.round(m.period), Math.round(sr * 0.025)));
    const c = Math.round(t);
    for (let j = -H; j <= H; j++) {
      const o = c + j, i = m.pos + j;
      if (o < 0 || o >= out.length || i < 0 || i >= x.length) continue;
      out[o] += x[i] * 0.5 * (1 + Math.cos((Math.PI * j) / H));
    }
    const hz = Math.min(2000, Math.max(30, hzAt(t / sr) || 100));
    t += sr / hz;
  }
  return out;
}

function nearest(arr, v) {
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
  if (lo > 0 && Math.abs(arr[lo - 1] - v) <= Math.abs(arr[lo] - v)) return lo - 1;
  return lo;
}

// Input range [s, e) played over `outLen` output samples. Longer notes keep
// the start and end of the sound at their natural speed (the attack of the
// vowel and the glide into the next consonant) and hold the middle, which
// is where the vowel is steadiest.
export function sustainMap(s, e, outLen, sr) {
  const L = Math.max(1, e - s);
  if (outLen <= L) return (t) => s + (t * L) / Math.max(1, outLen);
  const a = Math.min(L * 0.3, sr * 0.06);
  const r = Math.min(L * 0.3, sr * 0.07);
  const midIn = L - a - r, midOut = outLen - a - r;
  if (midIn < sr * 0.01) return (t) => s + (t * L) / outLen;
  return (t) => {
    if (t < a) return s + t;
    if (t > outLen - r) return s + L - (outLen - t);
    return s + a + ((t - a) * midIn) / midOut;
  };
}

// Moves the voiced sound x[s..e) to a note: `outLen` samples at the pitch
// `hzAt(t)`, with the same loudness as the input and short fades so it
// joins its neighbours without clicks.
export function fitToNote(x, an, s, e, outLen, hzAt, { fade = 0.006 } = {}) {
  const sr = an.sr;
  const marks = pitchMarks(x, an, s, e);
  const out = psola(x, sr, marks, outLen, hzAt, sustainMap(s, e, outLen, sr));
  let ein = 0, eout = 0;
  for (let i = s; i < e; i++) ein += x[i] * x[i];
  for (let i = 0; i < out.length; i++) eout += out[i] * out[i];
  if (eout > 0 && ein > 0) {
    const k = Math.sqrt((ein / Math.max(1, e - s)) / (eout / out.length));
    for (let i = 0; i < out.length; i++) out[i] *= k;
  }
  applyFades(out, Math.round(sr * fade));
  return out;
}

export function applyFades(buf, n, start = 0, end = buf.length) {
  const len = end - start;
  const f = Math.min(n, len >> 1);
  for (let i = 0; i < f; i++) {
    const k = i / f;
    buf[start + i] *= k;
    buf[end - 1 - i] *= k;
  }
  return buf;
}

// Cubic (Catmull-Rom) resampling. Speech from the voice model is 24 kHz;
// the song renders at 44.1 or 48 kHz.
export function resample(x, srIn, srOut, outLen = Math.round((x.length * srOut) / srIn)) {
  const out = new Float32Array(Math.max(0, outLen));
  if (!x.length) return out;
  const step = srIn / srOut;
  const n = x.length;
  const at = (i) => x[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let j = 0; j < out.length; j++) {
    const p = j * step;
    const i = Math.floor(p);
    if (i >= n) break;
    const t = p - i;
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    out[j] = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  return out;
}
