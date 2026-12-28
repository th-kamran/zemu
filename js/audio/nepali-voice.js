// Loads the Nepali voice behind "Clear words" on first use, in a worker
// (js/audio/nepali-worker.js): a Piper voice for Nepali (ne_NP) run by
// onnxruntime-web, with the espeak-ng phonemizer in WebAssembly. The
// runtime (about 30 MB) comes from jsDelivr, the voice (about 77 MB female,
// 63 MB male) from Hugging Face; the worker keeps them in Cache Storage.
//
// loadNepaliVoice(voice) resolves to tts(text) -> { audio, sampleRate,
// phonemes } as js/audio/clear-voice.js expects, or rejects with an Error
// whose `code` says why: 'unsupported', 'failed', 'stalled', 'slow' or
// 'AbortError'. voice is 'female' or 'male'.

export const NEPALI = Object.freeze({
  runtimeMB: 30,
  voices: Object.freeze({
    female: Object.freeze({ name: 'ne_NP-google-medium', sizeMB: 77, licence: 'CC BY-SA 4.0', data: 'OpenSLR 43 (Google)' }),
    male: Object.freeze({ name: 'ne_NP-chitwan-medium', sizeMB: 63, licence: 'CC0', data: 'Chitwan 1.0 (Open Home Foundation)' }),
  }),
});
// What the first download of a voice costs, in MB (rounded to 5).
export const nepaliDownloadMB = (voice = 'female') => Math.round((NEPALI.runtimeMB + NEPALI.voices[voice === 'male' ? 'male' : 'female'].sizeMB) / 5) * 5;

const STALL_MS = 90000;        // no word from the download for this long: give up
const RETRY_AFTER_MS = 120000; // a failed load is not tried again sooner
const SPEAK_TIMEOUT_MS = 90000;

const gender = (v) => (v === 'male' ? 'male' : 'female');
const state = { female: fresh(), male: fresh() };
function fresh() { return { loading: null, ready: false, failure: null, progress: 0, tts: null }; }
const listeners = new Set();

export function nepaliVoiceState(voice = 'female') {
  const s = state[gender(voice)];
  return { ready: s.ready, loading: !!s.loading && !s.ready, progress: s.progress, error: s.failure?.error?.message || '' };
}
export const isNepaliVoiceReady = (voice = 'female') => state[gender(voice)].ready;
// fn(state, voice) on any change.
export function onNepaliVoiceProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = (voice) => { for (const fn of listeners) { try { fn(nepaliVoiceState(voice), voice); } catch { /* ignore */ } } };

// Forget failed loads so the next request tries again.
export function resetNepaliVoice() { for (const s of Object.values(state)) if (!s.ready) s.failure = null; }

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// wait: stop waiting after this many ms (the load goes on in the background).
// signal: stop waiting when it aborts.
export function loadNepaliVoice(voice = 'female', { wait = 0, signal } = {}) {
  const g = gender(voice);
  const s = state[g];
  if (signal?.aborted) return Promise.reject(signal.reason?.name === 'AbortError' ? signal.reason : new DOMException('Cancelled', 'AbortError'));
  if (!s.loading) {
    if (s.failure && Date.now() - s.failure.at < RETRY_AFTER_MS) return Promise.reject(s.failure.error);
    s.failure = null;
    s.progress = 0;
    s.loading = start(g).then((tts) => { s.ready = true; s.progress = 1; s.tts = tts; emit(g); return tts; }, (e) => {
      s.failure = { error: e, at: Date.now() };
      s.loading = null;
      emit(g);
      throw e;
    });
    s.loading.catch(() => {});
    emit(g);
  }
  if (!wait && !signal) return s.loading;
  return new Promise((resolve, reject) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(signal.reason?.name === 'AbortError' ? signal.reason : new DOMException('Cancelled', 'AbortError')); };
    if (wait) timer = setTimeout(() => { done(); reject(fail('slow', 'The Nepali voice is still downloading.')); }, wait);
    signal?.addEventListener('abort', onAbort, { once: true });
    s.loading.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

function setProgress(voice, loaded, total) {
  const s = state[voice];
  const denom = Math.max(total || 0, nepaliDownloadMB(voice) * 1e6 * 0.5);
  s.progress = Math.max(s.progress, Math.min(0.99, loaded / denom));
  emit(voice);
}

// Tests swap in their own loader (the real model can't be fetched there):
// fn({ voice, setProgress(loaded, total) }) -> Promise<tts>.
let starter = null;
export function setNepaliVoiceLoader(fn) {
  starter = fn;
  for (const k of Object.keys(state)) state[k] = fresh();
  if (worker) { try { worker.terminate(); } catch { /* gone */ } worker = null; }
}

function start(voice) {
  if (starter) return Promise.resolve().then(() => starter({ voice, setProgress: (l, t) => setProgress(voice, l, t) }));
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') return Promise.reject(fail('unsupported', 'this browser has no WebAssembly workers'));
  return startWorker(voice);
}

// ---------- one worker for both voices ----------
let worker = null; // { w, calls, waiting: Map(voice -> {resolve, reject, stall}) }
function getWorker() {
  if (worker) return worker;
  let w;
  try { w = new Worker(new URL('./nepali-worker.js', import.meta.url)); }
  catch { throw fail('unsupported', 'this browser can’t start the voice'); }
  const calls = new Map();
  const waiting = new Map();
  const me = { w, calls, waiting };
  const broken = (err) => {
    for (const c of calls.values()) { clearTimeout(c.timer); c.reject(err); }
    calls.clear();
    for (const [v, c] of waiting) { clearTimeout(c.stall); c.reject(err); }
    waiting.clear();
    for (const [v, s] of Object.entries(state)) if (s.ready) { s.ready = false; s.loading = null; s.tts = null; s.failure = { error: err, at: Date.now() }; emit(v); }
    try { w.terminate(); } catch { /* gone */ }
    if (worker === me) worker = null;
  };
  w.onerror = (ev) => { ev.preventDefault?.(); broken(fail('failed', ev.message || 'the voice stopped working')); };
  w.onmessage = ({ data }) => {
    if (!data || typeof data !== 'object') return;
    const c = data.voice && waiting.get(data.voice);
    if (data.type === 'progress' && c) { setProgress(data.voice, data.loaded, data.total); c.arm(); }
    else if (data.type === 'ready' && c) { clearTimeout(c.stall); waiting.delete(data.voice); c.resolve(); }
    else if (data.type === 'load-error' && c) { clearTimeout(c.stall); waiting.delete(data.voice); c.reject(fail('failed', data.message || 'the voice could not load')); }
    else if (data.type === 'audio' || data.type === 'speak-error') {
      const call = calls.get(data.id);
      if (!call) return;
      calls.delete(data.id);
      clearTimeout(call.timer);
      if (data.type === 'audio') call.resolve({ audio: data.audio, sampleRate: data.sampleRate, phonemes: typeof data.phonemes === 'string' ? data.phonemes : undefined });
      else call.reject(fail('failed', data.message || 'the voice could not speak'));
    }
  };
  worker = me;
  return me;
}

let nextId = 1;
function startWorker(voice) {
  return new Promise((resolve, reject) => {
    let me;
    try { me = getWorker(); } catch (e) { reject(e); return; }
    const entry = { resolve: null, reject: null, stall: 0, arm: null };
    entry.arm = () => { clearTimeout(entry.stall); entry.stall = setTimeout(() => { me.waiting.delete(voice); reject(fail('stalled', 'the download stopped')); }, STALL_MS); };
    entry.resolve = () => resolve((text) => new Promise((res, rej) => {
      if (worker !== me) { rej(fail('failed', 'the voice stopped working')); return; }
      const id = nextId++;
      const timer = setTimeout(() => { me.calls.delete(id); rej(fail('failed', 'the voice took too long to speak')); }, SPEAK_TIMEOUT_MS);
      me.calls.set(id, { resolve: res, reject: rej, timer });
      me.w.postMessage({ type: 'speak', id, text: String(text), voice });
    }));
    entry.reject = reject;
    me.waiting.set(voice, entry);
    entry.arm();
    me.w.postMessage({ type: 'load', voice });
  });
}
