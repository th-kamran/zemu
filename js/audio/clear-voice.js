// "Clear words" lead vocal: a small text-to-speech voice speaks each lyric
// line, and every spoken syllable is then moved onto its melody note (pitch
// shifted and time stretched with TD-PSOLA, like auto-tune). The words are
// clear; the voice sounds synthetic and tuned, never like a real singer.
//
// No singing model runs in browsers today, so this is the practical route.
// The text-to-speech model is injected (`tts`), so everything here runs and
// is tested in Node with a fake voice. js/audio/kokoro.js loads the real one.
//
//   tts(text, { voice, signal }) -> Promise<{ audio: Float32Array, sampleRate }>

import { analyse, fitToNote, applyFades, resample } from './psola.js';
import { abortError } from './render-queue.js';
import { lineParts } from '../core/lyrics.js';
import { midiToFreq } from '../core/theory.js';

// Voices of the model for the song's voice setting.
export const CLEAR_VOICES = { female: 'af_heart', male: 'am_michael' };
export const voiceIdFor = (voice) => CLEAR_VOICES[voice === 'male' ? 'male' : 'female'];

// The lead voice track: the one voice track that is neither the harmony nor
// the ad-libs.
export function leadTrack(score) {
  return (score?.tracks || []).find((t) => t.inst === 'voice' && !t.harmony && !t.adlib) || null;
}

// Every letter must be Latin script for the English voice to say it.
const LETTER = /\p{L}/gu;
const LATIN = /\p{Script=Latin}/u;
export function isLatinText(text) {
  const letters = String(text || '').match(LETTER) || [];
  return letters.length > 0 && letters.every((c) => LATIN.test(c));
}

// What the voice is asked to say for a lyric line: the lead words only (the
// ad-libs in round brackets are sung by the backing voice), with symbols
// spelled out and anything that is not a word or plain punctuation removed.
export function speechText(line) {
  return lineParts(String(line || '')).lead
    .replace(/&/g, ' and ')
    .replace(/[()[\]{}<>*_~^|\\/#@=+"“”]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

// The lead's notes grouped by lyric line, in song seconds.
export function leadLines(score, leadIn = 0.05) {
  const lead = leadTrack(score);
  if (!lead || !score.lyricLines?.length) return [];
  const spb = 60 / score.bpm;
  const notes = lead.notes.slice().sort((a, b) => a.t - b.t);
  const lines = score.lyricLines.slice().sort((a, b) => a.t - b.t);
  const out = [];
  let k = 0;
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    const end = Math.min(l.t + l.d, li + 1 < lines.length ? lines[li + 1].t : Infinity);
    while (k < notes.length && notes[k].t < l.t - 1e-6) k++;
    const mine = [];
    while (k < notes.length && notes[k].t < end - 1e-6) mine.push(notes[k++]);
    if (!mine.length) continue;
    const say = speechText(l.text);
    out.push({
      text: l.text, say, latin: isLatinText(say),
      notes: mine.map((n) => ({ note: n, t: leadIn + n.t * spb, d: Math.max(0.03, n.d * spb), m: n.m, v: n.v, syl: n.syl || '' })),
    });
  }
  return out;
}

// ---------- splitting a spoken line into syllables ----------
// Boundaries go where the loudness dips and the next sound starts (an onset),
// and the pieces keep roughly the length their letters suggest. A dynamic
// programme picks exactly `count` pieces. Returns [[start, end], ...] in
// samples, back to back, covering the line without its silent edges.
export function splitSyllables(an, count, weights = null, { minFrames = 3 } = {}) {
  if (count <= 0 || !an.frames) return [];
  const hop = an.hop;
  const thr = an.peak * Math.pow(10, -45 / 20);
  let first = 0, last = an.frames - 1;
  while (first < last && an.rms[first] <= thr) first++;
  while (last > first && an.rms[last] <= thr) last--;
  const F = last + 1 - first;
  const at = (f) => (first + f) * hop;
  if (count === 1) return [[at(0), at(F)]];
  if (F < count * minFrames) return equalSplit(F, count).map(([a, b]) => [at(a), at(b)]);

  // Loudness 0..1 over the 50 dB below the peak, smoothed a little.
  const top = 20 * Math.log10(an.peak || 1e-9);
  const raw = new Float32Array(F + 3);
  for (let f = 0; f < F + 3; f++) {
    const r = an.rms[Math.min(an.frames - 1, first + f)] || 0;
    raw[f] = Math.max(0, Math.min(1, (20 * Math.log10(r + 1e-9) - (top - 50)) / 50));
  }
  const c = new Float32Array(F + 3);
  for (let f = 0; f < F + 3; f++) c[f] = (raw[Math.max(0, f - 1)] + raw[f] * 2 + raw[Math.min(F + 2, f + 1)]) / 4;
  const ALPHA = 2, BETA = 4, GAMMA = 0.6;
  const boundary = (f) => BETA * (c[f] - GAMMA * Math.max(0, c[f + 2] - c[f]));

  const w = [];
  for (let i = 0; i < count; i++) w.push(Math.max(0.2, weights?.[i] ?? 1));
  const W = w.reduce((a, b) => a + b, 0);
  const E = w.map((x) => (F * x) / W);
  const maxLen = E.map((e) => Math.ceil(Math.max(4 * e, (3 * F) / count, 30)));

  // cost[k][f]: best cost with k pieces ending at frame f.
  const cost = [new Float64Array(F + 1).fill(Infinity)];
  const from = [null];
  cost[0][0] = 0;
  for (let k = 1; k <= count; k++) {
    const row = new Float64Array(F + 1).fill(Infinity);
    const back = new Int32Array(F + 1).fill(-1);
    const lo = k * minFrames, hi = F - (count - k) * minFrames;
    const prev = cost[k - 1];
    for (let f = k === count ? F : lo; f <= hi; f++) {
      const bc = k < count ? boundary(f) : 0;
      const gLo = Math.max((k - 1) * minFrames, f - maxLen[k - 1]);
      for (let g = f - minFrames; g >= gLo; g--) {
        const p = prev[g];
        if (p === Infinity) continue;
        const r = Math.log((f - g) / E[k - 1]);
        const v = p + ALPHA * r * r + bc;
        if (v < row[f]) { row[f] = v; back[f] = g; }
      }
    }
    cost.push(row); from.push(back);
  }
  if (cost[count][F] === Infinity) return equalSplit(F, count).map(([a, b]) => [at(a), at(b)]);
  const bounds = [F];
  for (let k = count, f = F; k > 0; k--) { f = from[k][f]; bounds.unshift(f); }
  const out = [];
  for (let i = 0; i < count; i++) out.push([at(bounds[i]), at(bounds[i + 1])]);
  return out;
}

function equalSplit(F, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push([Math.round((i * F) / count), Math.round(((i + 1) * F) / count)]);
  return out;
}

// Rough relative length of each syllable from its letters.
export function syllableWeights(syls) {
  return syls.map((s) => Math.min(2.2, Math.max(0.7, 0.7 + 0.18 * String(s || '').replace(/[^\p{L}]/gu, '').length)));
}

// A piece of speech in three parts: the consonants before the vowel (kept as
// spoken), the voiced middle (moved onto the note), and the consonants after
// it (kept as spoken). Silent edges are dropped.
export function syllableParts(an, [S, E]) {
  const hop = an.hop;
  const quiet = an.peak * Math.pow(10, -40 / 20);
  const f0 = Math.floor(S / hop), f1 = Math.max(f0 + 1, Math.ceil(E / hop));
  let a = f0, b = f1 - 1;
  while (a < b && an.rms[a] < quiet) a++;
  while (b > a && an.rms[b] < quiet) b--;
  const s = Math.max(S, a * hop), e = Math.min(E, (b + 1) * hop);
  let v0 = -1, v1 = -1;
  for (let f = a; f <= b; f++) if (an.f0[f] > 0) { if (v0 < 0) v0 = f; v1 = f; }
  if (v0 < 0 || v1 - v0 < 2) return { onset: [s, e], core: null, coda: [e, e] };
  const c0 = Math.max(s, v0 * hop), c1 = Math.min(e, (v1 + 1) * hop);
  return { onset: [s, c0], core: [c0, c1], coda: [c1, e] };
}

// ---------- singing a line ----------
const PRE_MAX = 0.06;     // a consonant may start this long before its note
const ONSET_MAX = 0.12;   // longest consonant kept before the vowel
const CODA_MAX = 0.1;     // longest consonant kept after it
const XFADE = 0.006;
const MIN_CORE = 0.04;

// Pitch of a sung note over time: a quick scoop into the note, then a light
// vibrato on long notes.
export function noteHz(m, dur) {
  const f = midiToFreq(m);
  return (t) => {
    const scoop = t < 0.04 ? 0.97 + 0.03 * (t / 0.04) : 1;
    const vibAmt = dur > 0.35 && t > 0.25 ? Math.min(1, (t - 0.25) / 0.3) * 0.006 : 0;
    return f * scoop * (1 + vibAmt * Math.sin(2 * Math.PI * 5.3 * (t - 0.25)));
  };
}

function mixInto(out, buf, at, gain) {
  const o = Math.round(at);
  for (let i = 0; i < buf.length; i++) {
    const j = o + i;
    if (j >= 0 && j < out.length) out[j] += buf[i] * gain;
  }
}

function slice(x, a, b, fadeIn, fadeOut) {
  const s = Math.max(0, Math.round(a)), e = Math.min(x.length, Math.round(b));
  const out = x.slice(s, Math.max(s, e));
  const fi = Math.min(fadeIn, out.length >> 1), fo = Math.min(fadeOut, out.length >> 1);
  for (let i = 0; i < fi; i++) out[i] *= i / fi;
  for (let i = 0; i < fo; i++) out[out.length - 1 - i] *= i / fo;
  return out;
}

// Sings one line into `out` (a buffer at the speech's sample rate, song time
// 0 at index 0): `speech` is { x, an }, `notes` the line's notes in seconds.
export function singLine(out, speech, notes, parts) {
  const { x, an } = speech;
  const sr = an.sr;
  const xf = Math.round(XFADE * sr);
  const pre = parts.map((p) => {
    const on = p.onset[1] - p.onset[0];
    return Math.min(on, ONSET_MAX * sr, PRE_MAX * sr);
  });
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i], p = parts[i];
    const gain = Math.max(0.2, Math.min(1.3, (n.v || 0.85) / 0.85));
    const t0 = n.t * sr;
    let end = (n.t + n.d) * sr;
    if (i + 1 < notes.length) end = Math.min(end, notes[i + 1].t * sr - pre[i + 1]);
    const onLen = Math.min(p.onset[1] - p.onset[0], ONSET_MAX * sr);
    const start = t0 - pre[i];
    if (!p.core) {
      // Nothing voiced to hold (a whispered or very short piece): say it.
      mixInto(out, slice(x, p.onset[1] - onLen, p.onset[1], xf, xf), start, gain);
      continue;
    }
    if (onLen > 0) mixInto(out, slice(x, p.onset[1] - onLen, p.onset[1] + xf, Math.min(xf, onLen >> 2), xf), start, gain);
    const coreAt = start + onLen;
    const codaLen = Math.min(p.coda[1] - p.coda[0], CODA_MAX * sr);
    const coreLen = Math.max(MIN_CORE * sr, end - coreAt - codaLen);
    const sung = fitToNote(x, an, p.core[0], p.core[1], Math.round(coreLen + xf), noteHz(n.m, coreLen / sr));
    mixInto(out, sung, coreAt - (onLen > 0 ? xf : 0), gain);
    if (codaLen > 0) mixInto(out, slice(x, p.coda[0] - xf, p.coda[0] + codaLen, xf, xf), coreAt + coreLen - xf, gain);
  }
}

// ---------- speech cache ----------
// Spoken lines are kept by voice and text, so a chorus is spoken once and a
// second render of the song (another version, a download) speaks nothing.
// Bounded by memory: a line is about 100 KB of samples.
export function createSpeechCache({ maxBytes = 48 * 1024 * 1024 } = {}) {
  const map = new Map();
  const pending = new Map();
  let bytes = 0;
  const size = (v) => v.x.byteLength + v.an.rms.byteLength * 3;
  return {
    get(key) { const v = map.get(key); if (v) { map.delete(key); map.set(key, v); } return v || null; },
    set(key, v) {
      if (map.has(key)) { bytes -= size(map.get(key)); map.delete(key); }
      map.set(key, v); bytes += size(v);
      while (bytes > maxBytes && map.size > 1) {
        const [k, old] = map.entries().next().value;
        map.delete(k); bytes -= size(old);
      }
    },
    pending,
    clear() { map.clear(); pending.clear(); bytes = 0; },
    get bytes() { return bytes; },
    get size() { return map.size; },
  };
}
export const speechCache = createSpeechCache();

// Long lines are spoken in pieces (the model reads about 500 sounds at most).
function chunks(text, max = 200) {
  if (text.length <= max) return [text];
  const out = [];
  let cur = '';
  for (const w of text.split(' ')) {
    if (cur && cur.length + 1 + w.length > max) { out.push(cur); cur = ''; }
    cur = cur ? `${cur} ${w}` : w.slice(0, max);
  }
  if (cur) out.push(cur);
  return out;
}

function unlessAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    if (signal.aborted) { promise.catch(() => {}); onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
  });
}

async function speak(tts, text, voice, cache, signal) {
  const key = `${voice}\n${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let p = cache.pending.get(key);
  if (!p) {
    // Not tied to one caller's signal: a line another render also needs (or
    // the next render of this song) is kept when it arrives.
    p = (async () => {
      const parts = [];
      let sr = 0;
      for (const piece of chunks(text)) {
        const r = await tts(piece, { voice });
        const audio = r?.audio instanceof Float32Array ? r.audio : new Float32Array(r?.audio || []);
        const rate = Number(r?.sampleRate || r?.sampling_rate) || 24000;
        parts.push(sr && rate !== sr ? resample(audio, rate, sr) : audio);
        sr ||= rate;
      }
      const gap = Math.round(0.08 * sr);
      const x = new Float32Array(parts.reduce((n, a) => n + a.length, 0) + gap * (parts.length - 1));
      let o = 0;
      for (const a of parts) { x.set(a, o); o += a.length + gap; }
      const v = { x, an: analyse(x, sr), splits: new Map() };
      cache.set(key, v);
      return v;
    })();
    cache.pending.set(key, p);
    p.finally(() => cache.pending.delete(key)).catch(() => {});
  }
  return unlessAborted(p, signal);
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// The sung lead for a whole score, as one mono Float32Array at `sampleRate`
// and `length` samples (song time 0 at index 0, like the render).
//
// Returns { samples, synthNotes, lines, clearLines, skipped } where
// synthNotes is the set of lead notes the built-in voice should still sing:
// lines not in Latin script, and lines the voice said nothing for. Throws
// when the voice fails (the caller falls back to the built-in voice) or
// with an AbortError when `signal` aborts.
export async function renderClearLead(score, { tts, voice = 'female', sampleRate = 44100, length, leadIn = 0.05, signal, onProgress, cache = speechCache } = {}) {
  if (typeof tts !== 'function') throw new Error('No voice to speak with.');
  if (signal?.aborted) throw abortError(signal);
  const voiceId = CLEAR_VOICES[voice] ? voiceIdFor(voice) : voice;
  const lines = leadLines(score, leadIn);
  const synthNotes = new Set();
  const skipped = { script: 0, silent: 0 };
  const sungLines = [];
  for (const l of lines) {
    if (!l.say || !l.latin) { skipped.script++; for (const n of l.notes) synthNotes.add(n.note); continue; }
    sungLines.push(l);
  }
  const total = length ?? Math.ceil(((score.seconds || 0) + leadIn + 3) * sampleRate);
  if (!sungLines.length) return { samples: null, synthNotes, lines: lines.length, clearLines: 0, skipped };

  // Speak every distinct line first (that is the slow part), then sing.
  const unique = [...new Set(sungLines.map((l) => l.say))];
  const spoken = new Map();
  for (let i = 0; i < unique.length; i++) {
    spoken.set(unique[i], await speak(tts, unique[i], voiceId, cache, signal));
    onProgress && onProgress(0.8 * ((i + 1) / unique.length));
  }
  if (signal?.aborted) throw abortError(signal);

  const wsr = spoken.values().next().value.an.sr;
  const work = new Float32Array(Math.ceil((total / sampleRate) * wsr) + 1);
  let clearLines = 0;
  for (let i = 0; i < sungLines.length; i++) {
    const l = sungLines[i];
    const sp = spoken.get(l.say);
    if (!sp.x.length || sp.an.peak < 1e-5) { skipped.silent++; for (const n of l.notes) synthNotes.add(n.note); continue; }
    const count = l.notes.length;
    let parts = sp.splits.get(count);
    if (!parts) {
      parts = splitSyllables(sp.an, count, syllableWeights(l.notes.map((n) => n.syl))).map((seg) => syllableParts(sp.an, seg));
      sp.splits.set(count, parts);
    }
    singLine(work, sp, l.notes, parts);
    clearLines++;
    if (i % 4 === 3) {
      await tick();
      if (signal?.aborted) throw abortError(signal);
      onProgress && onProgress(0.8 + 0.15 * ((i + 1) / sungLines.length));
    }
  }
  if (!clearLines) return { samples: null, synthNotes, lines: lines.length, clearLines: 0, skipped };
  const level = levelTo(work, wsr, CLEAR_LEVEL);
  const samples = wsr === sampleRate ? fit(work, total) : resample(work, wsr, sampleRate, total);
  applyFades(samples, Math.round(sampleRate * 0.002));
  onProgress && onProgress(1);
  // gain: what the render plays the samples at, so the clear lead is as loud
  // as the built-in lead would be next to the harmony and ad-lib voices.
  return { samples, gain: level > 0 ? SYNTH_LEAD_RMS / level : 1, synthNotes, lines: lines.length, clearLines, skipped };
}

function fit(x, n) {
  if (x.length === n) return x;
  const out = new Float32Array(n);
  out.set(x.subarray(0, Math.min(n, x.length)));
  return out;
}

// The samples are levelled to CLEAR_LEVEL (RMS over the sung parts), with
// peaks kept under 1. The built-in lead voice measures about SYNTH_LEAD_RMS
// the same way (pop songs, both voices, a few seeds, in Chrome), so the
// render plays the clear lead at SYNTH_LEAD_RMS / level.
export const CLEAR_LEVEL = 0.15;
export const SYNTH_LEAD_RMS = 1.07;

// Scales x so its RMS over the sung parts is `target` (less if the peak
// would pass 0.98). Returns the RMS it ends at (0 for silence).
export function levelTo(x, sr, target) {
  const rms = activeRms(x, sr);
  if (!rms) return 0;
  let k = target / rms;
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  if (peak * k > 0.98) k = 0.98 / peak;
  for (let i = 0; i < x.length; i++) x[i] *= k;
  return rms * k;
}

export function activeRms(x, sr) {
  const win = Math.max(1, Math.round(sr * 0.05));
  let sum = 0, n = 0;
  for (let s = 0; s + win <= x.length; s += win) {
    let e = 0;
    for (let i = s; i < s + win; i++) e += x[i] * x[i];
    e /= win;
    if (e > 1e-7) { sum += e; n++; }
  }
  return n ? Math.sqrt(sum / n) : 0;
}
