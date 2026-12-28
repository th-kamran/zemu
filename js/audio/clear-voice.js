// "Clear words" lead vocal: a small text-to-speech voice speaks each lyric
// line, and every spoken syllable is then moved onto its melody note (pitch
// shifted and time stretched with TD-PSOLA, like auto-tune). The words are
// clear; the voice sounds synthetic and tuned, never like a real singer.
//
// No singing model runs in browsers today, so this is the practical route.
// The text-to-speech voices are injected (`voices.en`, `voices.ne`, or
// `tts` for English alone), so everything here runs and is tested in Node
// with fake voices. js/audio/kokoro.js loads the real English one (Kokoro),
// js/audio/nepali-voice.js the Nepali one (Piper); js/core/nepali.js picks
// the voice for each line.
//
//   tts(text, { voice }) -> Promise<{ audio: Float32Array, sampleRate, phonemes? }>

import { analyse, fitToNote, applyFades, resample } from './psola.js';
import { abortError } from './render-queue.js';
import { lineParts, lineSyllables } from '../core/lyrics.js';
import { midiToFreq } from '../core/theory.js';
import { lineLanguage, nepaliSpeech, looksHindi, hasDevanagari } from '../core/nepali.js';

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

// The lead's notes grouped by lyric line, in song seconds. Each line says
// which voice sings it (`lang`: 'en', 'ne' or null for the built-in synth,
// from js/core/nepali.js) and what that voice is asked to say (`speech`).
// lang: { mode: 'auto' | 'en' | 'ne', songNepali }.
export function leadLines(score, leadIn = 0.05, lang = {}) {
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
    const latin = isLatinText(say);
    const which = say ? lineLanguage(say, lang) : null;
    // English needs every letter in Latin script.
    const voiceLang = which === 'en' && !latin ? null : which;
    const speech = voiceLang === 'ne' ? nepaliSpeech(say) : say;
    // The composer gives each syllable of the lead one note, in order, so
    // the notes line up with the line's syllables (and their words).
    const syl = lineSyllables(lineParts(String(l.text)).lead);
    const aligned = syl.length === mine.length;
    let word = -1;
    out.push({
      text: l.text, say, latin, lang: voiceLang, speech,
      hindi: voiceLang === 'ne' && hasDevanagari(say) && looksHindi(say),
      notes: mine.map((n, i) => {
        if (aligned && syl[i].first) word++;
        return { note: n, t: leadIn + n.t * spb, d: Math.max(0.03, n.d * spb), m: n.m, v: n.v, syl: n.syl || '', ...(aligned ? { word, first: syl[i].first } : {}) };
      }),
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
  return syls.map((s) => {
    s = String(s || '');
    // Devanagari: a letter with its vowel sign; long vowels a little longer.
    if (/[\u0900-\u097F]/.test(s)) {
      const consonants = (s.match(/[\u0915-\u0939\u0958-\u095F]/g) || []).length;
      const long = /[\u093E\u0940\u0942\u0947-\u094C\u0906-\u0914]/.test(s) ? 0.25 : 0;
      const nasal = /[\u0901-\u0903]/.test(s) ? 0.1 : 0;
      return Math.min(2, 0.9 + 0.15 * consonants + long + nasal);
    }
    return Math.min(2.2, Math.max(0.7, 0.7 + 0.18 * s.replace(/[^\p{L}]/gu, '').length));
  });
}

// ---------- Devanagari syllables with no vowel ----------
// The composer gives every Devanagari letter group a note, but some are
// spoken without a vowel: a consonant with a halanta (the र् of गर्छु, the
// क् of क्षमा) and, mostly, a bare consonant at the end of a word (the ल of
// नेपाल, said "nepaal"). Such a note gets no vowel of its own: the vowel
// before it is held through it and the consonant is said at its end, so a
// consonant is never stretched into a note.
const VIRAMA_END = /[\u0915-\u0939\u0958-\u095F]\u093C?\u094D$/;
const BARE = /^[\u0915-\u0939\u0958-\u095F]\u093C?[\u0901\u0902]?$/;
const IPA_VOWEL = /[aeiouəʌɪʊɛɔæɐɑɒɜɨʉyøœɯɤ\u0303ː]/u;

// For a line's notes: true where the note's syllable has no vowel. When the
// voice reported its phonemes (one group per word), a word-final bare
// consonant has no vowel exactly when that word's phonemes end in a
// consonant; otherwise Nepali's rule is used: the final vowel is dropped,
// except after a halanta letter (सत्य) and in छ (गर्छ, "garchha").
export function voicelessSyllables(notes, phonemes = '') {
  const words = String(phonemes || '').trim().split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const nWords = notes.length && notes[notes.length - 1].word != null ? notes[notes.length - 1].word + 1 : 0;
  const usePh = words.length && words.length === nWords;
  return notes.map((n, i) => {
    const s = n.syl || '';
    if (!/[\u0900-\u097F]/.test(s)) return false;
    if (VIRAMA_END.test(s)) return true;
    if (n.word == null || !BARE.test(s) || /[\u0901\u0902]/.test(s)) return false;
    const last = i + 1 >= notes.length || notes[i + 1].word !== n.word;
    if (!last || n.first) return false;
    if (usePh) {
      const w = words[n.word].replace(/[^\p{L}\p{M}ː]/gu, '');
      return !!w && !IPA_VOWEL.test(w.slice(-1));
    }
    const prev = notes[i - 1]?.syl || '';
    return !VIRAMA_END.test(prev) && !/^छ/.test(s);
  });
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
// `dead` (optional): notes whose syllable has no vowel (see
// voicelessSyllables). The sung note before them is held through them, and
// their consonants follow it at speaking speed.
export function singLine(out, speech, notes, parts, dead = null) {
  const { x, an } = speech;
  const sr = an.sr;
  const xf = Math.round(XFADE * sr);
  const pre = parts.map((p) => {
    const on = p.onset[1] - p.onset[0];
    return Math.min(on, ONSET_MAX * sr, PRE_MAX * sr);
  });
  // Voiceless notes with a sung note before them in the line are held.
  let seen = false;
  const held = notes.map((_, i) => { const h = !!dead?.[i] && seen; if (!dead?.[i]) seen = true; return h; });
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i], p = parts[i];
    const gain = Math.max(0.2, Math.min(1.3, (n.v || 0.85) / 0.85));
    const t0 = n.t * sr;
    let end = (n.t + n.d) * sr;
    if (held[i]) continue; // said with the note before it
    // Voiceless notes after this one: hold through them, then say them.
    let tailAt = 0, tail = [], holding = false;
    {
      let k = i + 1;
      while (k < notes.length && held[k]) k++;
      if (k > i + 1) {
        holding = true;
        end = (notes[k - 1].t + notes[k - 1].d) * sr;
        if (k < notes.length) end = Math.min(end, notes[k].t * sr - pre[k]);
        for (let j = i + 1; j < k; j++) {
          const q = parts[j];
          const a = q.onset[0], b = q.coda[1] > q.onset[0] ? q.coda[1] : q.onset[1];
          const len = Math.min(Math.max(0, b - a), ONSET_MAX * sr);
          if (len > 0) tail.push([a, a + len]);
        }
        const tl = tail.reduce((m, [a, b]) => m + (b - a), 0);
        tailAt = Math.max(t0 + MIN_CORE * sr * 2, end - tl);
        end = tailAt;
      }
    }
    if (!holding && i + 1 < notes.length) end = Math.min(end, notes[i + 1].t * sr - pre[i + 1]);
    const sayTail = () => {
      let at = tailAt;
      for (const [a, b] of tail) { mixInto(out, slice(x, a, b, xf, xf), at - xf, gain); at += b - a; }
    };
    const onLen = Math.min(p.onset[1] - p.onset[0], ONSET_MAX * sr);
    const start = t0 - pre[i];
    if (!p.core) {
      // Nothing voiced to hold (a whispered or very short piece): say it.
      mixInto(out, slice(x, p.onset[1] - onLen, p.onset[1], xf, xf), start, gain);
      if (tail.length) sayTail();
      continue;
    }
    if (onLen > 0) mixInto(out, slice(x, p.onset[1] - onLen, p.onset[1] + xf, Math.min(xf, onLen >> 2), xf), start, gain);
    const coreAt = start + onLen;
    const codaLen = Math.min(p.coda[1] - p.coda[0], CODA_MAX * sr);
    const coreLen = Math.max(MIN_CORE * sr, end - coreAt - codaLen);
    const sung = fitToNote(x, an, p.core[0], p.core[1], Math.round(coreLen + xf), noteHz(n.m, coreLen / sr));
    mixInto(out, sung, coreAt - (onLen > 0 ? xf : 0), gain);
    if (codaLen > 0) mixInto(out, slice(x, p.coda[0] - xf, p.coda[0] + codaLen, xf, xf), coreAt + coreLen - xf, gain);
    if (tail.length) { tailAt = Math.max(tailAt, coreAt + coreLen + codaLen - xf); sayTail(); }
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

async function speak(tts, text, voice, cache, signal, prefix = '') {
  const key = `${prefix}${voice}\n${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let p = cache.pending.get(key);
  if (!p) {
    // Not tied to one caller's signal: a line another render also needs (or
    // the next render of this song) is kept when it arrives.
    p = (async () => {
      const parts = [];
      const phon = [];
      let sr = 0;
      for (const piece of chunks(text)) {
        const r = await tts(piece, { voice });
        const audio = r?.audio instanceof Float32Array ? r.audio : new Float32Array(r?.audio || []);
        const rate = Number(r?.sampleRate || r?.sampling_rate) || 24000;
        parts.push(sr && rate !== sr ? resample(audio, rate, sr) : audio);
        sr ||= rate;
        if (typeof r?.phonemes === 'string') phon.push(r.phonemes);
      }
      const gap = Math.round(0.08 * sr);
      const x = new Float32Array(parts.reduce((n, a) => n + a.length, 0) + gap * (parts.length - 1));
      let o = 0;
      for (const a of parts) { x.set(a, o); o += a.length + gap; }
      const v = { x, an: analyse(x, sr), splits: new Map(), phonemes: phon.join(' ') };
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
// voices: { en, ne }: the English and the Nepali text-to-speech voice
// (either may be missing); `tts` alone is the English voice. lang: { mode,
// songNepali } picks the voice for each line (js/core/nepali.js).
//
// Returns { samples, synthNotes, lines, clearLines, skipped, sung } where
// synthNotes is the set of lead notes the built-in voice should still sing:
// lines no voice here can say (skipped.script; skipped.nepali of them are
// Nepali lines with no Nepali voice) and lines the voice said nothing for
// (skipped.silent). sung counts the lines each voice sang, and hindi the
// Hindi lines the Nepali voice sang. Throws when a voice fails (the caller
// falls back to the built-in voice) or with an AbortError when `signal`
// aborts.
export async function renderClearLead(score, { tts, voices, lang = {}, voice = 'female', sampleRate = 44100, length, leadIn = 0.05, signal, onProgress, cache = speechCache } = {}) {
  const have = { en: voices ? voices.en : tts, ne: voices ? voices.ne : null };
  if (typeof have.en !== 'function' && typeof have.ne !== 'function') throw new Error('No voice to speak with.');
  if (signal?.aborted) throw abortError(signal);
  const gender = voice === 'male' || voice === CLEAR_VOICES.male ? 'male' : 'female';
  const voiceId = CLEAR_VOICES[voice] ? voiceIdFor(voice) : voice;
  const lines = leadLines(score, leadIn, lang);
  const synthNotes = new Set();
  const skipped = { script: 0, silent: 0, nepali: 0 };
  const sung = { en: 0, ne: 0 };
  let hindi = 0;
  const sungLines = [];
  for (const l of lines) {
    if (!l.speech || !l.lang || typeof have[l.lang] !== 'function') {
      skipped.script++;
      if (l.lang === 'ne') skipped.nepali++;
      for (const n of l.notes) synthNotes.add(n.note);
      continue;
    }
    sungLines.push(l);
  }
  const total = length ?? Math.ceil(((score.seconds || 0) + leadIn + 3) * sampleRate);
  const result = (samples, extra = {}) => ({ samples, synthNotes, lines: lines.length, clearLines: 0, skipped, sung, hindi, ...extra });
  if (!sungLines.length) return result(null);

  // Speak every distinct line first (that is the slow part), then sing.
  const job = (l) => (l.lang === 'ne' ? ['ne:', gender] : ['', voiceId]);
  const keyOf = (l) => `${job(l)[0]}${job(l)[1]}\n${l.speech}`;
  const unique = [...new Map(sungLines.map((l) => [keyOf(l), l])).values()];
  const spoken = new Map();
  for (let i = 0; i < unique.length; i++) {
    const l = unique[i];
    const [prefix, id] = job(l);
    spoken.set(keyOf(l), await speak(have[l.lang], l.speech, id, cache, signal, prefix));
    onProgress && onProgress(0.8 * ((i + 1) / unique.length));
  }
  if (signal?.aborted) throw abortError(signal);

  // Lines spoken at another rate (the two voices differ) are resampled to
  // the first one's.
  const wsr = spoken.values().next().value.an.sr;
  const atRate = (sp) => {
    if (sp.an.sr === wsr) return sp;
    sp.rates ||= new Map();
    let r = sp.rates.get(wsr);
    if (!r) {
      const x = resample(sp.x, sp.an.sr, wsr);
      r = { x, an: analyse(x, wsr), splits: new Map(), phonemes: sp.phonemes };
      sp.rates.set(wsr, r);
    }
    return r;
  };
  const work = new Float32Array(Math.ceil((total / sampleRate) * wsr) + 1);
  let clearLines = 0;
  for (let i = 0; i < sungLines.length; i++) {
    const l = sungLines[i];
    const sp = atRate(spoken.get(keyOf(l)));
    if (!sp.x.length || sp.an.peak < 1e-5) { skipped.silent++; for (const n of l.notes) synthNotes.add(n.note); continue; }
    const count = l.notes.length;
    const dead = l.lang === 'ne' ? voicelessSyllables(l.notes, sp.phonemes) : null;
    const splitKey = `${count}|${dead ? dead.map((d) => (d ? 1 : 0)).join('') : ''}`;
    let parts = sp.splits.get(splitKey);
    if (!parts) {
      const w = syllableWeights(l.notes.map((n) => n.syl)).map((v, k) => (dead?.[k] ? 0.25 : v));
      parts = splitSyllables(sp.an, count, w).map((seg) => syllableParts(sp.an, seg));
      sp.splits.set(splitKey, parts);
    }
    singLine(work, sp, l.notes, parts, dead && dead.some(Boolean) ? dead : null);
    clearLines++;
    sung[l.lang]++;
    if (l.hindi) hindi++;
    if (i % 4 === 3) {
      await tick();
      if (signal?.aborted) throw abortError(signal);
      onProgress && onProgress(0.8 + 0.15 * ((i + 1) / sungLines.length));
    }
  }
  if (!clearLines) return result(null);
  const level = levelTo(work, wsr, CLEAR_LEVEL);
  const samples = wsr === sampleRate ? fit(work, total) : resample(work, wsr, sampleRate, total);
  applyFades(samples, Math.round(sampleRate * 0.002));
  onProgress && onProgress(1);
  // gain: what the render plays the samples at, so the clear lead is as loud
  // as the built-in lead would be next to the harmony and ad-lib voices.
  return result(samples, { gain: level > 0 ? SYNTH_LEAD_RMS / level : 1, clearLines });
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
