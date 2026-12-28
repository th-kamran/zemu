// Worker for js/audio/kokoro.js: loads the text-to-speech voice and speaks
// one line at a time (the model can't run two at once).
//
// in:  { type: 'load', url, model, dtype, device }
//      { type: 'speak', id, text, voice, speed }
// out: { type: 'progress', loaded, total } | { type: 'ready' } | { type: 'load-error', message }
//      { type: 'audio', id, audio, sampleRate } | { type: 'speak-error', id, message }

let model = null;
let loading = null;
let chain = Promise.resolve();
const ALLOWED = /^https:\/\/cdn\.jsdelivr\.net\/npm\/kokoro-js@[\d.]+\/dist\/kokoro\.web\.js$/;

self.onmessage = ({ data }) => {
  if (!data || typeof data !== 'object') return;
  if (data.type === 'load') load(data);
  else if (data.type === 'speak') speak(data);
};

function load({ url, model: id, dtype, device }) {
  if (loading) return;
  loading = (async () => {
    if (!ALLOWED.test(String(url))) throw new Error('unexpected library address');
    let mod;
    try { mod = await import(url); } catch { throw new Error('its library could not be downloaded'); }
    const files = new Map();
    model = await mod.KokoroTTS.from_pretrained(id, {
      dtype, device,
      progress_callback: (p) => {
        if (p?.file && p.status === 'progress') files.set(p.file, [p.loaded || 0, p.total || 0]);
        let loaded = 0, total = 0;
        for (const [a, b] of files.values()) { loaded += a; total += b; }
        self.postMessage({ type: 'progress', loaded, total });
      },
    }).catch((e) => {
      throw /fetch|network|load/i.test(String(e?.message)) ? new Error('its model could not be downloaded') : e;
    });
  })();
  loading.then(() => self.postMessage({ type: 'ready' }), (e) => {
    loading = null;
    self.postMessage({ type: 'load-error', message: String(e?.message || e).slice(0, 200) });
  });
}

function speak({ id, text, voice, speed }) {
  chain = chain.then(async () => {
    try {
      if (!model) throw new Error('the voice is not loaded');
      const r = await model.generate(String(text).slice(0, 1000), { voice, speed });
      const audio = r.audio instanceof Float32Array ? r.audio : new Float32Array(r.audio);
      self.postMessage({ type: 'audio', id, audio, sampleRate: r.sampling_rate || 24000 }, [audio.buffer]);
    } catch (e) {
      self.postMessage({ type: 'speak-error', id, message: String(e?.message || e).slice(0, 200) });
    }
  });
}
