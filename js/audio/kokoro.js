// Loads the text-to-speech voice behind "Clear words" (Kokoro, Apache-2.0)
// on first use: the library from a CDN and the model (about 90 MB, 8-bit)
// from Hugging Face. Both stay in the browser's own caches afterwards
// ("transformers-cache" and "kokoro-voices"), outside this app's service
// worker cache. It runs in a worker so the page stays responsive while it
// speaks; where module workers are missing it runs on the page instead.
//
// loadClearVoice() resolves to tts(text, { voice }) -> { audio, sampleRate }
// as js/audio/clear-voice.js expects, or rejects with an Error whose `code`
// says why: 'unsupported', 'failed', 'stalled', 'slow' or 'AbortError'.

export const KOKORO = Object.freeze({
  url: 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/dist/kokoro.web.js',
  model: 'onnx-community/Kokoro-82M-v1.0-ONNX',
  dtype: 'q8',
  device: 'wasm',
  sizeMB: 92,
  speed: 0.9,
});

const STALL_MS = 90000;      // no word from the download for this long: give up
const RETRY_AFTER_MS = 120000; // a failed load is not tried again sooner
const SPEAK_TIMEOUT_MS = 90000;

let loading = null;   // Promise<tts>
let ready = false;
let failure = null;   // { error, at }
let progress = 0;
const listeners = new Set();

export function clearVoiceState() {
  return { ready, loading: !!loading && !ready, progress, error: failure?.error?.message || '' };
}
export const isClearVoiceReady = () => ready;
export function onClearVoiceProgress(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = () => { for (const fn of listeners) { try { fn(clearVoiceState()); } catch { /* ignore */ } } };

// Forget a failed load so the next request tries again (the user turned the
// setting off and on, or pressed retry).
export function resetClearVoice() { if (!ready) { failure = null; } }

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// wait: stop waiting after this many ms (the load goes on in the background).
// signal: stop waiting when it aborts.
export function loadClearVoice({ wait = 0, signal } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException('Cancelled', 'AbortError'));
  if (!loading) {
    if (failure && Date.now() - failure.at < RETRY_AFTER_MS) return Promise.reject(failure.error);
    failure = null;
    progress = 0;
    loading = start().then((tts) => { ready = true; progress = 1; emit(); return tts; }, (e) => {
      failure = { error: e, at: Date.now() };
      loading = null;
      emit();
      throw e;
    });
    loading.catch(() => {});
    emit();
  }
  if (!wait && !signal) return loading;
  return new Promise((resolve, reject) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    const onAbort = () => { done(); reject(signal.reason?.name === 'AbortError' ? signal.reason : new DOMException('Cancelled', 'AbortError')); };
    if (wait) timer = setTimeout(() => { done(); reject(fail('slow', 'The Clear words voice is still downloading.')); }, wait);
    signal?.addEventListener('abort', onAbort, { once: true });
    loading.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

function setProgress(loaded, total) {
  const denom = Math.max(total || 0, KOKORO.sizeMB * 1e6);
  progress = Math.max(progress, Math.min(0.99, loaded / denom));
  emit();
}

// Tests swap in their own loader (the real model can't be fetched there).
let starter = null;
export function setClearVoiceLoader(fn) { starter = fn; loading = null; ready = false; failure = null; progress = 0; }

function start() {
  if (starter) return starter({ setProgress });
  return startDefault();
}

async function startDefault() {
  if (typeof WebAssembly !== 'object') throw fail('unsupported', 'this browser has no WebAssembly');
  if (typeof Worker === 'function') {
    try { return await startWorker(); }
    catch (e) { if (e.code !== 'no-worker') throw e; }
  }
  return startHere();
}

// ---------- in a worker ----------
function startWorker() {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(new URL('./kokoro-worker.js', import.meta.url), { type: 'module' }); }
    catch { reject(fail('no-worker', 'no module workers')); return; }
    let heard = false, settled = false, stall = 0;
    const calls = new Map();
    let nextId = 1;
    const armStall = () => { clearTimeout(stall); stall = setTimeout(() => finish(fail('stalled', 'the download stopped')), STALL_MS); };
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(stall);
      if (err) { w.terminate(); reject(err); } else resolve(value);
    };
    w.onerror = (ev) => {
      ev.preventDefault?.();
      // An error before the worker said anything: it could not start (no
      // module workers). Anything later is a real failure.
      if (!heard) finish(fail('no-worker', 'the worker did not start'));
      else broken(fail('failed', ev.message || 'the voice stopped working'));
    };
    const broken = (err) => {
      finish(err);
      for (const c of calls.values()) c.reject(err);
      calls.clear();
      ready = false; loading = null; failure = { error: err, at: Date.now() };
      emit();
    };
    w.onmessage = ({ data }) => {
      heard = true;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'progress') { setProgress(data.loaded, data.total); armStall(); }
      else if (data.type === 'ready') finish(null, tts);
      else if (data.type === 'load-error') finish(fail('failed', data.message || 'the voice could not load'));
      else if (data.type === 'audio' || data.type === 'speak-error') {
        const c = calls.get(data.id);
        if (!c) return;
        calls.delete(data.id);
        clearTimeout(c.timer);
        if (data.type === 'audio') c.resolve({ audio: data.audio, sampleRate: data.sampleRate });
        else c.reject(fail('failed', data.message || 'the voice could not speak'));
      }
    };
    const tts = (text, { voice } = {}) => new Promise((res, rej) => {
      const id = nextId++;
      const timer = setTimeout(() => { calls.delete(id); rej(fail('failed', 'the voice took too long to speak')); }, SPEAK_TIMEOUT_MS);
      calls.set(id, { resolve: res, reject: rej, timer });
      w.postMessage({ type: 'speak', id, text: String(text), voice, speed: KOKORO.speed });
    });
    armStall();
    w.postMessage({ type: 'load', url: KOKORO.url, model: KOKORO.model, dtype: KOKORO.dtype, device: KOKORO.device });
  });
}

// ---------- on the page ----------
async function startHere() {
  let mod;
  try { mod = await import(/* webpackIgnore: true */ KOKORO.url); }
  catch { throw fail('failed', 'its library could not be downloaded'); }
  const files = new Map();
  let stall = 0;
  const stalled = new Promise((_, reject) => {
    const arm = () => { clearTimeout(stall); stall = setTimeout(() => reject(fail('stalled', 'the download stopped')), STALL_MS); };
    arm();
    files.arm = arm;
  });
  let model;
  try {
    model = await Promise.race([stalled, mod.KokoroTTS.from_pretrained(KOKORO.model, {
      dtype: KOKORO.dtype, device: KOKORO.device,
      progress_callback: (p) => {
        if (p?.file && p.status === 'progress') files.set(p.file, [p.loaded || 0, p.total || 0]);
        let l = 0, t = 0;
        for (const [a, b] of files.values()) { l += a; t += b; }
        setProgress(l, t);
        files.arm();
      },
    })]);
  } catch (e) {
    throw e.code ? e : fail('failed', /fetch|network|load/i.test(String(e?.message)) ? 'its model could not be downloaded' : String(e?.message || e).slice(0, 120));
  } finally { clearTimeout(stall); }
  let chain = Promise.resolve();
  return (text, { voice } = {}) => {
    const run = chain.then(async () => {
      const r = await model.generate(String(text), { voice, speed: KOKORO.speed });
      return { audio: r.audio, sampleRate: r.sampling_rate };
    });
    chain = run.catch(() => {});
    return run;
  };
}
