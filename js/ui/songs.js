// Song model, rendering queue, audio cache and downloads.
//
// A song record: { id, kind: 'song', source: 'engine' | 'ai', spec, createdAt,
//   favorite, duration, parentId?, label?, audio?: Blob (source 'ai' only) }
// Engine songs are rendered from spec + seed on demand. Rendered audio is
// kept in a small LRU cache because a 3-minute song with stems takes
// hundreds of MB as float samples.

import { compose, normalizeSpec, sungLyrics } from '../core/composer.js';
import { describeSpec } from '../core/prompt.js';
import { GENRES, MOODS, NOTE_NAMES } from '../core/theory.js';
import { renderScore, STEMS, STEM_LABELS } from '../audio/render.js';
import { createRenderQueue, abortError, isAbortError } from '../audio/render-queue.js';
import { coverBlob, drawCover } from '../media/art.js';
import { getSettings } from '../store/settings.js';
import { getVoiceProfile, knownVoiceId, onVoiceChange } from '../store/voice.js';
import { applyVoiceFit, fitRange } from '../core/voice-fit.js';

// The file writers load on first download, so the studio opens faster.
const exporters = () => Promise.all([
  import('../export/wav.js'), import('../export/mp3.js'), import('../export/midi.js'),
  import('../export/zip.js'), import('../export/pdf.js'),
]).then(([wav, mp3, midi, zip, pdf]) => ({ ...wav, ...mp3, ...midi, ...zip, ...pdf }));
import { downloadBlob, safeFileName, toast } from './dom.js';

export { STEMS, STEM_LABELS, isAbortError };

const LEAD_IN = 0.05;
const cache = new Map(); // id -> { mix, stems, sampleRate, duration, score, lyricLines }
const MAX_CACHE = 3; // full renders with stems
const renders = createRenderQueue();

export function songTitle(song) { return song?.spec?.title || 'Untitled'; }
export function songSubtitle(song) {
  if (!song?.spec) return '';
  if (song.source === 'ai') return ['Local AI', song.spec.style || GENRES[song.spec.genre]?.name].filter(Boolean).join(' · ');
  return describeSpec(song.spec);
}
export function songColor(song) { return GENRES[song?.spec?.genre]?.color || '#E8441E'; }
export function songTags(song) {
  const s = song?.spec || {};
  const out = [];
  if (GENRES[s.genre]) out.push({ text: GENRES[s.genre].name, color: GENRES[s.genre].color });
  if (MOODS[s.mood]) out.push({ text: MOODS[s.mood].name });
  out.push({ text: s.instrumental ? 'Instrumental' : s.voiceProfile ? 'My voice' : (s.voice === 'male' ? 'Male vocal' : 'Female vocal') });
  if (song.label) out.push({ text: song.label });
  return out;
}

// fitLyrics: the lyrics come from another song (a remix, a cover, the second
// version on the Create page) and were fitted to its length at its tempo.
// Keep only the lines this song sings, so the song card matches the song.
export function makeSong(spec, extra = {}, { fitLyrics = false } = {}) {
  const full = normalizeSpec(spec);
  if (fitLyrics) {
    const lyrics = sungLyrics(full);
    if (lyrics !== full.lyrics) full.lyrics = lyrics;
  }
  return { id: extra.id || randomId(), kind: 'song', source: 'engine', spec: full, createdAt: Date.now(), favorite: false, ...extra, spec: full };
}
function randomId() {
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function cached(id) { return cache.get(id) || null; }
// Also bound the cache by memory: a 10-minute song with stems is ~1 GB of
// float samples, so three of those must not stay around.
const MAX_CACHE_BYTES = 768 * 1024 * 1024;
const bytesOf = (r) => {
  let n = 0;
  for (const ch of [r.mix, ...Object.values(r.stems || {})]) for (const c of ch || []) n += c?.byteLength || 0;
  return n;
};
function remember(id, value) {
  cache.delete(id);
  cache.set(id, value);
  let total = 0;
  for (const v of cache.values()) total += bytesOf(v);
  while (cache.size > 1 && (cache.size > MAX_CACHE || total > MAX_CACHE_BYTES)) {
    const oldest = cache.keys().next().value;
    total -= bytesOf(cache.get(oldest));
    cache.delete(oldest);
  }
}
export function forget(id) { cache.delete(id); }

// Render (or fetch from cache). Renders run one at a time, and callers for
// the same song share one render. Pass a signal to stop waiting: the render
// is cancelled once no caller is waiting for it any more. Callers without a
// signal (downloads) are never cancelled.
export function renderSong(song, { onProgress, signal } = {}, again = false) {
  // A song sung in "My voice" needs to know the voice profile first.
  if (!again && usesVoiceProfile(song) && knownVoiceId() === undefined) {
    return getVoiceProfile().catch(() => null).then(() => renderSong(song, { onProgress, signal }, true));
  }
  const style = vocalStyleOf(song);
  const vk = voiceKeyOf(song);
  const lk = langKeyOf(style);
  const hit = cache.get(song.id);
  if (hit && fitsStyle(hit, style, vk, song.id)) { remember(song.id, hit); onProgress && onProgress(1); return Promise.resolve(hit); }
  // The vocal style, lyrics language and voice are part of the job: a
  // render with another one already running is not joined.
  return renders.request(`${song.id}|${style}|${vk}|${lk}`, async (report, jobSignal) => {
    report(0.01);
    const out = song.source === 'ai' ? await decodeAiSong(song, jobSignal) : await renderEngineSong(song, report, jobSignal);
    // Nobody wants it any more: don't push a wanted song out of the cache.
    if (jobSignal.aborted) throw abortError(jobSignal);
    remember(song.id, out);
    report(1);
    return out;
  }, { signal, onProgress });
}

async function renderEngineSong(song, report, signal) {
  let score = compose(song.spec);
  report(0.03);
  const style = vocalStyleOf(song);
  // "Sing in: My voice": the vocals move into the user's range and the
  // built-in singer takes their base voice and vowel resonances. If the
  // profile was deleted or recorded again, the song uses the built-in voice.
  let voiceOpts = null, match = '';
  const vk = voiceKeyOf(song);
  if (usesVoiceProfile(song)) {
    const prof = await getVoiceProfile();
    if (prof && prof.id === song.spec.voiceProfile) {
      const range = fitRange(prof.analysis);
      if (range) score = applyVoiceFit(score, range);
      voiceOpts = { base: prof.analysis.base === 'male' ? 'male' : 'female', formantScale: prof.analysis.formantScale };
      match = 'matched';
    } else {
      match = 'missing';
      clearNotice('voice-missing', 'This song was matched to a voice that has been deleted or recorded again, so it uses the built-in voice.');
    }
  }
  let leadVoice = null, used = 'synth', retry = false;
  let base = 0.03;
  fallbackOf.delete(song.id);
  if (style === 'clear') {
    try {
      const { out, failed } = await clearLead(score, song, signal, (v) => report(0.03 + v * 0.5), voiceOpts?.base);
      if (out.samples) { leadVoice = out; used = 'clear'; }
      // Lines sung by the built-in voice because a voice is missing are
      // sung again once it is ready.
      if (failed.length) fallbackOf.set(song.id, failed.map((f) => f.need));
      for (const f of failed) clearNotice(f.code === 'ne-consent' ? 'ne-consent' : `${f.code || 'failed'}-${f.need[0]}`, clearFailText(f.error, f.need));
      const other = out.skipped.script - out.skipped.nepali;
      if (other > 0) clearNotice('script', getSettings().lyricsLang === 'en' && out.lines > 0
        ? 'Lines in Devanagari or other scripts are sung by the built-in voice. Set Lyrics language to Auto or Nepali to sing Nepali lines with the Nepali voice.'
        : 'Lines in scripts other than Latin and Devanagari are sung by the built-in voice, since Clear words sings English and Nepali.');
      else if (!out.clearLines && !failed.length) clearNotice('silent', 'The Clear words voice said nothing for these lyrics, so this song uses the built-in voice.');
      if (out.hindi) clearNotice('hindi', 'Hindi lines are sung with the Nepali voice, the closest one there is, so some words may sound Nepali.');
    } catch (e) {
      if (isAbortError(e) || signal?.aborted) throw abortError(signal);
      retry = e?.code !== 'script' && e?.code !== 'ne-consent';
      if (e?.need) fallbackOf.set(song.id, e.needs || [e.need]);
      clearNotice(e?.code === 'ne-consent' ? 'ne-consent' : e?.code || 'failed', clearFailText(e, e?.need));
    }
    base = 0.53;
  }
  let r = await renderScore(score, { signal, leadVoice, voice: voiceOpts, onProgress: (v) => report(base + v * (0.98 - base)) });
  if (vk.startsWith('c:') && match === 'matched') {
    try { r = await withClonedVocals(r, song.cloneVocals, signal); match = 'cloned'; }
    catch (e) {
      if (isAbortError(e) || signal?.aborted) throw abortError(signal);
      clearNotice('clone-bad', 'The cloned vocals of this song could not be read, so it uses the matched built-in voice.');
    }
  }
  const spb = 60 / score.bpm;
  const lyricLines = score.lyricLines.map((l) => ({ t: LEAD_IN + l.t * spb, d: l.d * spb, text: l.text, section: l.section }));
  if (!song.duration || Math.abs(song.duration - r.duration) > 0.5) song.duration = r.duration;
  const lk = langKeyOf(style);
  return { mix: r.mix, stems: r.stems, sampleRate: r.sampleRate, duration: r.duration, score, lyricLines, vocal: { style, used, retry, ...(lk && lk !== 'auto' ? { lang: lk } : {}), ...(vk ? { voiceKey: vk, match } : {}) } };
}

// ---------- My voice (Voice studio) ----------
export function usesVoiceProfile(song) {
  return song?.source === 'engine' && !song.spec?.instrumental && typeof song.spec?.voiceProfile === 'string' && !!song.spec.voiceProfile;
}

// '' (built-in voice), 'm:<id>' (matched to the current profile), 'c:<id>'
// (cloned vocals from the user's own server) or 'm:none' (the profile it was
// made with is gone, so the built-in voice sings).
function voiceKeyOf(song) {
  if (!usesVoiceProfile(song)) return '';
  const id = song.spec.voiceProfile;
  if (knownVoiceId() !== id) return 'm:none';
  return song.cloneVocals instanceof Blob && song.cloneOf === id ? `c:${id}` : `m:${id}`;
}

// A new or deleted profile: renders made with the old one go.
onVoiceChange(() => {
  for (const [id, v] of [...cache]) if (v.vocal?.voiceKey) cache.delete(id);
});

// The score a song is sung from (MIDI downloads use it too).
export async function scoreFor(song) {
  let score = compose(song.spec);
  if (usesVoiceProfile(song)) {
    const prof = await getVoiceProfile();
    const range = prof && prof.id === song.spec.voiceProfile ? fitRange(prof.analysis) : null;
    if (range) score = applyVoiceFit(score, range);
  }
  return score;
}

// What the certificate says about the voice, or undefined for the built-in one.
async function voiceLine(song) {
  if (!usesVoiceProfile(song)) return undefined;
  const prof = await getVoiceProfile();
  if (!prof || prof.id !== song.spec.voiceProfile) return undefined;
  if (song.cloneVocals instanceof Blob && song.cloneOf === prof.id) return "Cloned with consent from the creator's own recorded voice (on the creator's own local AI server)";
  return "Matched to the creator's own recorded voice (range and tone; the built-in singer sings)";
}

function activeLevel(ch) {
  const [L, R] = ch;
  const win = 4096;
  let sum = 0, n = 0;
  for (let s = 0; s + win < L.length; s += win) {
    let e = 0;
    for (let j = s; j < s + win; j += 4) e += L[j] * L[j] + R[j] * R[j];
    e /= win / 2;
    if (e > 1e-7) { sum += e; n++; }
  }
  return n ? Math.sqrt(sum / n) : 0;
}

// Swap the vocals stem for the converted one and remix: the new vocals are
// levelled to the old ones, and the mix is kept under full scale.
async function withClonedVocals(r, blob, signal) {
  if (!r.stems?.vocals) return r;
  const data = await unlessAborted(blob.arrayBuffer(), signal);
  const ctx = new OfflineAudioContext(2, 1, r.sampleRate);
  const buf = await unlessAborted(ctx.decodeAudioData(data), signal);
  const n = r.mix[0].length;
  const L = new Float32Array(n), R = new Float32Array(n);
  const a = buf.getChannelData(0), b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a;
  L.set(a.subarray(0, Math.min(n, a.length))); R.set(b.subarray(0, Math.min(n, b.length)));
  const old = r.stems.vocals;
  const want = activeLevel(old), have = activeLevel([L, R]);
  if (!(have > 0)) throw new Error('The cloned vocals are silent.');
  const k = Math.min(20, Math.max(0.05, want / have));
  const mL = new Float32Array(n), mR = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    L[i] *= k; R[i] *= k;
    mL[i] = r.mix[0][i] - old[0][i] + L[i];
    mR[i] = r.mix[1][i] - old[1][i] + R[i];
    peak = Math.max(peak, Math.abs(mL[i]), Math.abs(mR[i]));
  }
  if (peak > 0.99) { const g = 0.99 / peak; for (let i = 0; i < n; i++) { mL[i] *= g; mR[i] *= g; } }
  return { ...r, mix: [mL, mR], stems: { ...r.stems, vocals: [L, R] } };
}

// "Clone with my local AI server (real clone)": the song's matched vocals
// stem and the user's own recorded take go to their own server (Seed-VC),
// which returns the vocals in their voice. The song keeps the result
// (song.cloneVocals, song.cloneOf) and is mixed with it from then on. The
// caller saves the song.
export async function cloneSongVocals(song, { onProgress, signal } = {}) {
  const report = (v, s) => { if (onProgress) { try { onProgress(v, s); } catch { /* UI */ } } };
  const s = getSettings();
  if (!s.aiEnabled) throw new Error('Turn on your local AI server in Settings first.');
  const prof = await getVoiceProfile();
  if (!usesVoiceProfile(song) || !prof || prof.id !== song.spec.voiceProfile) throw new Error('This song is not sung in your current voice, so it can’t be cloned.');
  const { LocalAI } = await import('../ai/local.js');
  const ai = new LocalAI(s.aiUrl, s.aiToken);
  const health = await ai.health({ signal });
  if (!health.capabilities?.voice) throw new Error('Your local AI server has no voice conversion model (Seed-VC) installed');
  const plain = { ...song, cloneVocals: undefined, cloneOf: undefined };
  const r = await renderSong(plain, { signal, onProgress: (v) => report(v * 0.15, 'rendering') });
  if (!r.stems?.vocals) throw new Error('This song has no vocals to clone.');
  const [L, R] = r.stems.vocals;
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) mono[i] = 0.5 * (L[i] + R[i]);
  const { encodeWav } = await import('../export/wav.js');
  const vocal = new Blob([encodeWav([mono], r.sampleRate)], { type: 'audio/wav' });
  const out = await ai.voiceConvert(vocal, prof.take, { signal, onProgress: (p, st) => report(0.15 + 0.85 * (p || 0), st) });
  // Deleted or recorded again while the server worked: keep nothing.
  const now = await getVoiceProfile();
  if (!now || now.id !== prof.id) throw new Error('Your voice was deleted or recorded again while it was being cloned, so the result was thrown away.');
  song.cloneVocals = out;
  song.cloneOf = prof.id;
  forget(song.id);
  return song;
}

// ---------- Clear words lead vocal ----------
// Loaded only when the setting is on, so the studio starts as fast as before.
// Each lyric line is sung by the English voice (Kokoro) or the Nepali voice
// (Piper), picked by Lyrics language; each voice downloads only when a song
// first needs it.
const RENDER_RATE = 44100;
const LOAD_WAIT_MS = 180000; // a render waits this long for the first download
let kokoroMod = null, nepaliMod = null;
const clearVoiceMod = () => import('../audio/clear-voice.js');
const kokoro = () => import('../audio/kokoro.js').then((m) => { kokoroMod = m; return m; });
const nepali = () => import('../audio/nepali-voice.js').then((m) => { nepaliMod = m; watchNepali(m); return m; });
const nepaliCore = () => import('../core/nepali.js');

// 'clear' or 'synth' for this song as things stand now.
export function vocalStyleOf(song) {
  const s = getSettings();
  if (song?.source !== 'engine' || song.spec?.instrumental) return 'synth';
  return s.vocalStyle === 'clear' && s.clearConsent ? 'clear' : 'synth';
}
// The lyrics language a Clear words render is made for ('' for the synth).
const langKeyOf = (style) => (style === 'clear' ? getSettings().lyricsLang || 'auto' : '');

// A cached render fits when it was made for this style, language and voice.
// One that left lines to the built-in voice because a voice could not load
// (or the Nepali voice was not downloaded yet) is made again once that voice
// is ready.
const fallbackOf = new Map(); // song id -> ['en' | 'ne:female' | 'ne:male', ...]
const voiceReady = (need) => (need === 'en' ? !!kokoroMod?.isClearVoiceReady() : !!nepaliMod?.isNepaliVoiceReady(need.slice(3)));
function fitsStyle(hit, style, vk = '', id = '') {
  if (!hit.vocal) return style === 'synth' && !vk;
  if (hit.vocal.style !== style || (hit.vocal.voiceKey || '') !== vk) return false;
  if (style === 'clear' && (hit.vocal.lang || 'auto') !== langKeyOf(style)) return false;
  return !(fallbackOf.get(id) || []).some(voiceReady);
}

async function clearLead(score, song, signal, report, voiceBase) {
  const [cv, ne] = await Promise.all([clearVoiceMod(), nepaliCore()]);
  const s = getSettings();
  const lang = { mode: s.lyricsLang, songNepali: ne.songSaysNepali(song.spec) };
  const lines = cv.leadLines(score, LEAD_IN, lang);
  const needEn = lines.some((l) => l.lang === 'en' && l.speech);
  const needNe = lines.some((l) => l.lang === 'ne' && l.speech);
  // Nothing either voice can say: no download.
  if (!needEn && !needNe) {
    const e = new Error(s.lyricsLang === 'en' && lines.some((l) => ne.hasDevanagari(l.say))
      ? 'Lyrics language is English, so these Devanagari lyrics use the built-in voice. Set it to Auto or Nepali for the Nepali voice.'
      : 'Clear words sings English and Nepali lyrics, so this song uses the built-in voice.');
    e.code = 'script';
    throw e;
  }
  const gender = (voiceBase || song.spec.voice) === 'male' ? 'male' : 'female';
  // Downloads share the first 15% of the progress.
  const parts = needEn && needNe ? 2 : 1;
  const prog = { en: 0, ne: 0 };
  const show = () => report(0.15 * (prog.en + prog.ne) / parts);
  const failed = [];
  const voices = {};
  const tasks = [];
  if (needEn) tasks.push((async () => {
    const kk = await kokoro();
    const watching = !kk.isClearVoiceReady();
    const stop = watching ? kk.onClearVoiceProgress((st) => { if (!st.ready) { prog.en = st.progress; show(); } }) : null;
    if (watching) showDownload(kk);
    try { voices.en = await kk.loadClearVoice({ wait: LOAD_WAIT_MS, signal }); }
    catch (e) { if (isAbortError(e) || signal?.aborted) throw e; failed.push({ need: 'en', code: e?.code, error: e }); }
    finally { stop && stop(); }
  })());
  if (needNe) tasks.push((async () => {
    const need = `ne:${gender}`;
    if (!s.nepaliConsent) { const e = new Error('ne-consent'); e.code = 'ne-consent'; failed.push({ need, code: 'ne-consent', error: e }); return; }
    const nv = await nepali();
    const watching = !nv.isNepaliVoiceReady(gender);
    const stop = watching ? nv.onNepaliVoiceProgress((st, v) => { if (v === gender && !st.ready) { prog.ne = st.progress; show(); } }) : null;
    if (watching) showNepaliDownload(nv, gender);
    try { voices.ne = await nv.loadNepaliVoice(gender, { wait: LOAD_WAIT_MS, signal }); }
    catch (e) { if (isAbortError(e) || signal?.aborted) throw e; failed.push({ need, code: e?.code, error: e }); }
    finally { stop && stop(); }
  })());
  await Promise.all(tasks);
  if (signal?.aborted) throw abortError(signal);
  if (!voices.en && !voices.ne) {
    // No voice at all: the whole lead is the built-in voice.
    const f = failed.find((x) => x.code !== 'ne-consent') || failed[0];
    const e = f.error;
    e.need = f.need;
    e.needs = failed.map((x) => x.need);
    throw e;
  }
  const length = Math.ceil((score.seconds + LEAD_IN + 3) * RENDER_RATE);
  const out = await cv.renderClearLead(score, { voices, lang, voice: voiceBase || song.spec.voice, sampleRate: RENDER_RATE, length, leadIn: LEAD_IN, signal, onProgress: (v) => report(0.15 + 0.85 * v) });
  return { out, failed };
}

function clearFailText(e, need = 'en') {
  const nep = String(need || '').startsWith('ne');
  const what = nep ? 'The Nepali voice' : 'The Clear words voice';
  const tail = nep ? 'so Nepali lines use the built-in voice' : 'so this song uses the built-in voice';
  if (e?.code === 'script') return e.message;
  if (e?.code === 'ne-consent') return 'Nepali lines are sung by the built-in voice until you download the Nepali voice: press "Download the Nepali voice" under Lyrics language (Settings, or the Voice area on Create).';
  if (e?.code === 'slow') return `${what} is still downloading, ${tail} for now.`;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline) return `${what} needs a connection for its first download, ${tail}.`;
  if (e?.code === 'unsupported') return `This browser can’t run ${what.replace(/^The /, 'the ')}, ${tail}.`;
  const why = String(e?.message || '').replace(/[.\s]+$/, '').slice(0, 120);
  return `${what} could not load${why ? ` (${why})` : ''}, ${tail}.`;
}

// One toast per reason at a time (two versions render one after the other).
const noticeAt = new Map();
function clearNotice(reason, text) {
  const now = Date.now();
  if (now - (noticeAt.get(reason) || 0) < 20000) return;
  noticeAt.set(reason, now);
  try { toast(text, reason === 'script' || reason === 'hindi' || reason === 'ne-consent' ? '' : 'error', 9000); } catch { /* no page (tests) */ }
}

let downloadToast = null;
function showDownload(kk) {
  if (downloadToast) return;
  try {
    const t = toast('Downloading the Clear words voice (about 90 MB, once)…', '', 600000);
    downloadToast = t;
    const off = kk.onClearVoiceProgress((st) => {
      if (st.ready || !st.loading) {
        off(); t.remove(); downloadToast = null;
        if (st.ready) toast('The Clear words voice is ready.', 'ok', 3000);
        return;
      }
      t.textContent = `Downloading the Clear words voice (about 90 MB, once)… ${Math.round(st.progress * 100)}%`;
    });
  } catch { downloadToast = null; }
}

const neToasts = new Map();
function showNepaliDownload(nv, voice) {
  if (neToasts.has(voice)) return;
  try {
    const label = `Downloading the Nepali ${voice} voice (about ${nv.nepaliDownloadMB(voice)} MB, once)…`;
    const t = toast(label, '', 600000);
    neToasts.set(voice, t);
    const off = nv.onNepaliVoiceProgress((st, v) => {
      if (v !== voice) return;
      if (st.ready || !st.loading) {
        off(); t.remove(); neToasts.delete(voice);
        if (st.ready) toast('The Nepali voice is ready.', 'ok', 3000);
        return;
      }
      t.textContent = `${label} ${Math.round(st.progress * 100)}%`;
    });
  } catch { neToasts.delete(voice); }
}

// When a Nepali voice becomes ready, songs that left Nepali lines to the
// built-in voice are sung again on their next play.
let watchingNepali = false;
function watchNepali(nv) {
  if (watchingNepali) return;
  watchingNepali = true;
  nv.onNepaliVoiceProgress((st, v) => {
    if (!st.ready) return;
    for (const [id, needs] of fallbackOf) if (needs.includes(`ne:${v}`) && cache.has(id)) cache.delete(id);
  });
}

// Start the one-time download now (after the user agreed to it), so the
// first song doesn't wait for all of it.
export async function prepareClearVoice() {
  const kk = await kokoro();
  kk.resetClearVoice();
  if (kk.isClearVoiceReady()) return true;
  showDownload(kk);
  try { await kk.loadClearVoice(); return true; }
  catch (e) { clearNotice(e?.code || 'failed', clearFailText(e).replace(/, so this song uses the built-in voice( for now)?\./, '. Songs use the built-in voice until it works.')); return false; }
}

export async function prepareNepaliVoice(voice = 'female') {
  if (!getSettings().nepaliConsent) return false;
  const nv = await nepali();
  nv.resetNepaliVoice();
  if (nv.isNepaliVoiceReady(voice)) return true;
  showNepaliDownload(nv, voice);
  try { await nv.loadNepaliVoice(voice); return true; }
  catch (e) { clearNotice(`${e?.code || 'failed'}-n`, clearFailText(e, 'ne').replace(/, so Nepali lines use the built-in voice( for now)?\./, '. Nepali lines use the built-in voice until it works.')); return false; }
}

// Settle with `promise`, or reject with an AbortError as soon as `signal`
// aborts. The work behind the promise can't be stopped (decodeAudioData has
// no cancel), but the render queue is free for the next job at once.
function unlessAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    if (signal.aborted) { promise.catch(() => {}); onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

let decodeCtx = null;
async function decodeAiSong(song, signal) {
  if (!song.audio) throw new Error('This song has no audio saved.');
  if (signal?.aborted) throw abortError(signal);
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  decodeCtx = decodeCtx || new AC();
  const data = await unlessAborted(song.audio.arrayBuffer(), signal);
  const buf = await unlessAborted(decodeCtx.decodeAudioData(data), signal);
  if (signal?.aborted) throw abortError(signal);
  const L = buf.getChannelData(0).slice();
  const R = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
  return { mix: [L, R], stems: null, sampleRate: buf.sampleRate, duration: buf.duration, score: null, lyricLines: aiLyricLines(song, buf.duration) };
}

// Spread lyric lines evenly when we don't know the real timing.
function aiLyricLines(song, duration) {
  const lines = String(song.spec.lyrics || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^\[.*\]$/.test(l));
  if (!lines.length || song.spec.instrumental) return [];
  const start = Math.min(10, duration * 0.08), span = duration * 0.85 - start;
  const d = span / lines.length;
  return lines.map((text, i) => ({ t: start + i * d, d, text }));
}

// ---------- variations ----------
export function variant(song, changes, label) {
  const spec = { ...song.spec, ...changes };
  if (changes.genre && changes.genre !== song.spec.genre) { delete spec.bpm; delete spec.scale; }
  return makeSong(spec, { parentId: song.id, label }, { fitLyrics: true });
}
export function extendSong(song) {
  if ((song.spec.extend | 0) >= 4) throw new Error('This song is already extended as far as it goes.');
  return variant(song, { extend: (song.spec.extend | 0) + 1, title: song.spec.title }, 'Extended');
}
export function remixSong(song) {
  return variant(song, { seed: (Math.random() * 2 ** 32) >>> 0, bpm: undefined }, 'Remix');
}
export function coverSong(song, genre) {
  return variant(song, { genre, title: song.spec.title }, `Cover · ${GENRES[genre]?.name || genre}`);
}

// ---------- downloads ----------
function base(song) { return safeFileName(songTitle(song), 'zecomposer-song'); }

export async function downloadAs(song, format, { onProgress } = {}) {
  const name = base(song);
  const s = getSettings();
  const { encodeWav, encodeMp3, scoreToMidi, makeZip, certificatePdf } = await exporters();
  if (format === 'cover') { downloadBlob(await coverBlob(coverOpts(song, 1600)), `${name} - cover.png`); return; }
  if (format === 'lyrics') {
    const text = song.spec.instrumental ? `${songTitle(song)}\n\n(Instrumental)\n` : `${songTitle(song)}\n\n${String(song.spec.lyrics || '').trim()}\n`;
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${name} - lyrics.txt`); return;
  }
  if (format === 'certificate') {
    const pdf = certificatePdf({
      title: songTitle(song), artist: s.artist || undefined, createdAt: new Date(song.createdAt || Date.now()).toISOString(),
      genre: song.source === 'ai' ? 'Local AI' : GENRES[song.spec.genre]?.name, bpm: song.spec.bpm, key: song.spec.key != null ? `${NOTE_NAMES[song.spec.key]} ${song.spec.scale || ''}`.trim() : undefined,
      durationSec: song.duration, seed: song.spec.seed, engine: song.source === 'ai' ? 'Local AI server' : (song.spec.engine || 'studio'), songId: song.id,
      voice: await voiceLine(song),
    });
    downloadBlob(new Blob([pdf], { type: 'application/pdf' }), `${name} - certificate.pdf`); return;
  }
  if (format === 'midi') {
    if (song.source === 'ai') throw new Error('MIDI is only available for songs made by the built-in engine.');
    downloadBlob(new Blob([scoreToMidi(await scoreFor(song))], { type: 'audio/midi' }), `${name}.mid`); return;
  }
  const r = await renderSong(song, { onProgress: (v) => onProgress && onProgress(v * 0.5) });
  if (format === 'wav') { downloadBlob(new Blob([encodeWav(r.mix, r.sampleRate)], { type: 'audio/wav' }), `${name}.wav`); onProgress && onProgress(1); return; }
  if (format === 'mp3') {
    const mp3 = await encodeMp3(r.mix, r.sampleRate, { kbps: s.mp3kbps, onProgress: (v) => onProgress && onProgress(0.5 + v * 0.5) });
    downloadBlob(new Blob([mp3], { type: 'audio/mpeg' }), `${name}.mp3`); return;
  }
  if (format === 'stems' || format === 'vocals' || format === 'instrumental') {
    if (!r.stems) throw new Error('Stems for local-AI songs come from the Stems page (vocal remover).');
    if (format === 'stems') {
      const files = Object.entries(r.stems).map(([k, ch], i) => ({ name: `${name} - ${i + 1} ${STEM_LABELS[k]}.wav`, data: encodeWav(ch, r.sampleRate) }));
      files.push({ name: `${name} - full mix.wav`, data: encodeWav(r.mix, r.sampleRate) });
      downloadBlob(new Blob([makeZip(files)], { type: 'application/zip' }), `${name} - stems.zip`);
    } else {
      const ch = format === 'vocals' ? r.stems.vocals : instrumentalOf(r);
      if (!ch) throw new Error('This song has no vocals.');
      downloadBlob(new Blob([encodeWav(ch, r.sampleRate)], { type: 'audio/wav' }), `${name} - ${format}.wav`);
    }
    onProgress && onProgress(1);
    return;
  }
  throw new Error('Unknown format: ' + format);
}

export function instrumentalOf(r) {
  const parts = Object.entries(r.stems || {}).filter(([k]) => k !== 'vocals').map(([, v]) => v);
  if (!parts.length) return null;
  const n = parts[0][0].length;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (const [a, b] of parts) for (let i = 0; i < n; i++) { L[i] += a[i]; R[i] += b[i]; }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  if (peak > 0.99) { const k = 0.99 / peak; for (let i = 0; i < n; i++) { L[i] *= k; R[i] *= k; } }
  return [L, R];
}

export function coverOpts(song, size = 512) {
  const s = song.spec || {};
  return { title: songTitle(song), subtitle: getSettings().artist || 'ZECOMPOSER', genre: s.genre, mood: s.mood, seed: (s.seed ^ (s.extend | 0)) >>> 0, color: songColor(song), size };
}
export function coverCanvas(song, size = 256) {
  const c = document.createElement('canvas');
  drawCover(c, coverOpts(song, size));
  c.setAttribute('role', 'img');
  c.setAttribute('aria-label', `Cover art for ${songTitle(song)}`);
  return c;
}

export async function withProgressToast(label, fn) {
  const t = toast(`${label}…`, '', 600000);
  try {
    const out = await fn((v) => { t.textContent = `${label}… ${Math.round(v * 100)}%`; });
    t.remove();
    return out;
  } catch (e) {
    t.remove();
    if (!isAbortError(e)) toast(e.message || String(e), 'error', 7000);
    throw e;
  }
}
