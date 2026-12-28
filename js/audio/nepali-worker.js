// Worker for js/audio/nepali-voice.js: the Nepali voice behind "Clear
// words". A Piper voice (VITS, ONNX) run by onnxruntime-web, with the
// espeak-ng phonemizer compiled to WebAssembly (piper-phonemize), all
// downloaded on first use and kept in the browser's Cache Storage
// ("zemu-nepali-voice-v1"), outside this app's offline cache.
//
// A classic worker (not a module), since the phonemizer is a classic script
// loaded with importScripts. Lines are spoken one at a time.
//
// in:  { type: 'load', voice: 'female' | 'male' }
//      { type: 'speak', id, text, voice }
// out: { type: 'progress', voice, loaded, total } | { type: 'ready', voice } | { type: 'load-error', voice, message }
//      { type: 'audio', id, audio, sampleRate, phonemes } | { type: 'speak-error', id, message }

/* eslint-env worker */
/* global ort, createPiperPhonemize */

const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const PHON = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/';
const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/ne/ne_NP/';
// The voices (rhasspy/piper-voices). Female: "google", 18 speakers trained
// on Google's OpenSLR 43 Nepali recordings (CC BY-SA 4.0). Male: "chitwan",
// one speaker trained on the Chitwan 1.0 dataset (CC0).
const VOICES = {
  female: { url: HF + 'google/medium/ne_NP-google-medium.onnx', bytes: 76.8e6 },
  male: { url: HF + 'chitwan/medium/ne_NP-chitwan-medium.onnx', bytes: 63.2e6 },
};
const RUNTIME = [
  { url: ORT + 'ort-wasm-simd-threaded.wasm', bytes: 11.25e6 },
  { url: PHON + 'piper_phonemize.wasm', bytes: 0.64e6 },
  { url: PHON + 'piper_phonemize.data', bytes: 18.08e6 },
];
const CACHE = 'zemu-nepali-voice-v1';
// A touch slower than speech, which suits singing.
const LENGTH = 1.1;

let runtime = null; // Promise<{ phonemize }>
const loaded = new Map(); // voice -> Promise<{ session, config, sid }>
let chain = Promise.resolve();

self.onmessage = ({ data }) => {
  if (!data || typeof data !== 'object') return;
  if (data.type === 'load') load(data.voice);
  else if (data.type === 'speak') speak(data);
};

// ---------- downloads ----------
async function openCache() {
  try { return typeof caches === 'object' ? await caches.open(CACHE) : null; } catch { return null; }
}

// The file's bytes, from the cache or the network. onBytes(n) reports
// progress as it arrives.
async function fetchBytes(url, onBytes) {
  const cache = await openCache();
  try {
    const hit = cache && await cache.match(url);
    if (hit) { const b = await hit.arrayBuffer(); onBytes(b.byteLength, true); return b; }
  } catch { /* read it again */ }
  let res;
  try { res = await fetch(url, { mode: 'cors', credentials: 'omit' }); }
  catch { throw new Error('its files could not be downloaded'); }
  if (!res.ok) throw new Error(`a file could not be downloaded (${res.status})`);
  let buf;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); n += value.byteLength;
      onBytes(n, false);
    }
    const all = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.byteLength; }
    buf = all.buffer;
  } else {
    buf = await res.arrayBuffer();
    onBytes(buf.byteLength, false);
  }
  if (cache) cache.put(url, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return buf;
}

// Progress over a set of files, as one number.
function tracker(voice, files) {
  const got = new Map();
  const total = files.reduce((n, f) => n + f.bytes, 0);
  return (f) => (n) => {
    got.set(f.url, Math.min(n, f.bytes * 1.5));
    let sum = 0;
    for (const v of got.values()) sum += v;
    self.postMessage({ type: 'progress', voice, loaded: sum, total: Math.max(total, sum) });
  };
}

// ---------- the runtime: onnxruntime-web and the phonemizer ----------
function loadRuntime(progress) {
  if (runtime) return runtime;
  runtime = (async () => {
    try { importScripts(ORT + 'ort.wasm.min.js'); }
    catch { throw new Error('its runtime could not be downloaded'); }
    const [ortWasm, phWasm, phData] = await Promise.all(RUNTIME.map((f) => fetchBytes(f.url, progress(f))));
    // One thread: GitHub Pages can't turn on cross-origin isolation.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmBinary = ortWasm;
    ort.env.wasm.wasmPaths = { mjs: ORT + 'ort-wasm-simd-threaded.mjs', wasm: ORT + 'ort-wasm-simd-threaded.wasm' };
    try { importScripts(PHON + 'piper_phonemize.js'); }
    catch { throw new Error('its phonemizer could not be downloaded'); }
    let out = [];
    const mod = await createPiperPhonemize({
      print: (line) => out.push(line),
      printErr: () => {},
      wasmBinary: phWasm,
      getPreloadedPackage: () => phData,
      locateFile: (name) => PHON + name,
    });
    // Text to espeak-ng phonemes (one string per character, " " between words).
    const phonemize = (text) => {
      out = [];
      mod.callMain(['-l', 'ne', '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
      const line = out.filter((l) => l.trim().startsWith('{')).pop();
      if (!line) return [];
      return JSON.parse(line).phonemes || [];
    };
    phonemize('नमस्ते'); // warms it up and checks it works
    return { phonemize };
  })();
  runtime.catch(() => { runtime = null; });
  return runtime;
}

function load(voice) {
  voice = voice === 'male' ? 'male' : 'female';
  if (!loaded.has(voice)) {
    const v = VOICES[voice];
    const files = [...(runtime ? [] : RUNTIME), v];
    const progress = tracker(voice, files);
    const p = (async () => {
      const [rt, model, configBuf] = await Promise.all([
        loadRuntime(progress),
        fetchBytes(v.url, progress(v)),
        fetchBytes(v.url + '.json', () => {}),
      ]);
      let config;
      try { config = JSON.parse(new TextDecoder().decode(configBuf)); }
      catch { throw new Error('its settings could not be read'); }
      if (!config?.phoneme_id_map) throw new Error('its settings could not be read');
      let session;
      try { session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); }
      catch (e) { throw new Error('its model could not be started' + (e?.message ? `: ${String(e.message).slice(0, 80)}` : '')); }
      const speakers = Number(config.num_speakers) || 1;
      const sid = speakers > 1 ? Math.min(speakers - 1, Math.max(0, Number(config.default_speaker_id ?? config.speaker_id ?? 0) || 0)) : -1;
      return { rt, session, config, sid };
    })();
    p.catch(() => loaded.delete(voice));
    loaded.set(voice, p);
  }
  loaded.get(voice).then(() => self.postMessage({ type: 'ready', voice }), (e) => {
    self.postMessage({ type: 'load-error', voice, message: String(e?.message || e).slice(0, 200) });
  });
}

// espeak-ng phonemes to the voice's ids: "^", then each phoneme followed by
// the pad "_", then "$". Phonemes the voice joins into one (vowel clusters
// such as "aɪ" in newer voices) are matched longest first; ones it doesn't
// know are left out.
function toIds(phonemes, map) {
  const one = (k) => (Array.isArray(map[k]) ? map[k] : null);
  const pad = one('_')?.[0] ?? 0, bos = one('^')?.[0] ?? 1, eos = one('$')?.[0] ?? 2;
  const multi = Object.keys(map).filter((k) => [...k].length > 1).sort((a, b) => b.length - a.length);
  const s = phonemes.join('');
  const ids = [bos, pad];
  for (let i = 0; i < s.length;) {
    let k = multi.find((m) => s.startsWith(m, i));
    if (!k) k = String.fromCodePoint(s.codePointAt(i));
    const id = one(k);
    if (id) ids.push(...id, pad);
    i += k.length;
  }
  ids.push(eos);
  return ids;
}

function speak({ id, text, voice }) {
  voice = voice === 'male' ? 'male' : 'female';
  chain = chain.then(async () => {
    try {
      const v = loaded.get(voice);
      if (!v) throw new Error('the voice is not loaded');
      const { rt, session, config, sid } = await v;
      const clean = String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 600).trim();
      const ph = rt.phonemize(clean);
      if (!ph.length) { self.postMessage({ type: 'audio', id, audio: new Float32Array(0), sampleRate: config.audio?.sample_rate || 22050, phonemes: '' }); return; }
      const ids = toIds(ph, config.phoneme_id_map);
      const inf = config.inference || {};
      const feeds = {
        input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
        input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
        scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) * LENGTH, inf.noise_w ?? 0.8]), [3]),
      };
      if (sid >= 0 && session.inputNames.includes('sid')) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(sid)]), [1]);
      const res = await session.run(feeds);
      const data = res[session.outputNames[0]].data;
      const audio = data instanceof Float32Array ? data.slice() : Float32Array.from(data);
      self.postMessage({ type: 'audio', id, audio, sampleRate: config.audio?.sample_rate || 22050, phonemes: ph.join('') }, [audio.buffer]);
    } catch (e) {
      self.postMessage({ type: 'speak-error', id, message: String(e?.message || e).slice(0, 200) });
    }
  });
}
