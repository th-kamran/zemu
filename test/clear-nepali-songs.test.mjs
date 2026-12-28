// Nepali Clear words in songs.js: the Nepali voice is only downloaded after
// the user agreed, Lyrics language is part of the render, a voice that can't
// load leaves its lines to the built-in voice (and they are sung again once
// it is ready), and renders can be cancelled. A fake Nepali voice stands in
// for the real one; the English voice can't load in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSettings } from '../js/store/settings.js';
import { makeSong, renderSong, cached } from '../js/ui/songs.js';
import { setNepaliVoiceLoader, isNepaliVoiceReady } from '../js/audio/nepali-voice.js';

const tick = () => new Promise((r) => setImmediate(r));
function fake() {
  const store = {};
  const proxy = new Proxy(function () {}, {
    get(_, k) {
      if (k === 'connect') return (dest) => dest;
      if (k === 'then' || typeof k === 'symbol') return undefined;
      if (!(k in store)) store[k] = fake();
      return store[k];
    },
    set(_, k, v) { store[k] = v; return true; },
    apply: () => proxy,
  });
  return proxy;
}
const counts = { osc: 0, sources: [], buffers: [] };
class FakeOfflineContext {
  constructor({ numberOfChannels, length, sampleRate }) {
    Object.assign(this, { numberOfChannels, length, sampleRate, currentTime: 0, destination: fake() });
    this.suspends = new Map();
  }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    const b = { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: (c) => data[c] };
    counts.buffers.push(b);
    return b;
  }
  createOscillator() { counts.osc++; return fake(); }
  createBufferSource() { const s = fake(); counts.sources.push(s); return s; }
  suspend(t) { return new Promise((resolve) => this.suspends.set(t, resolve)); }
  resume() { const r = this.onResume; this.onResume = null; r && r(); return Promise.resolve(); }
  async startRendering() {
    for (;;) {
      await tick();
      const times = [...this.suspends.keys()].sort((a, b) => a - b);
      if (!times.length) break;
      const hit = this.suspends.get(times[0]);
      this.suspends.delete(times[0]);
      const resumed = new Promise((r) => { this.onResume = r; });
      hit();
      await resumed;
    }
    return this.createBuffer(this.numberOfChannels, this.length, this.sampleRate);
  }
}
for (const k of ['createGain', 'createBiquadFilter', 'createWaveShaper', 'createPeriodicWave', 'createChannelMerger',
  'createDynamicsCompressor', 'createChannelSplitter', 'createConvolver', 'createDelay', 'createStereoPanner', 'createConstantSource']) {
  FakeOfflineContext.prototype[k] = () => fake();
}
globalThis.OfflineAudioContext = FakeOfflineContext;

function nepaliVoice(log) {
  return async (text) => {
    log.push(text);
    const sr = 22050, n = Math.round(0.6 * sr), x = new Float32Array(n);
    let ph = 0;
    for (let i = 0; i < n; i++) { ph += 190 / sr; x[i] = (ph % 1 < 0.1 ? 0.3 : 0) * Math.min(1, i / 300, (n - i) / 300); }
    return { audio: x, sampleRate: sr, phonemes: '' };
  };
}
const NE = '[Verse]\nम तिमीलाई माया गर्छु\nमेरो देश नेपाल';

test('Nepali lyrics without the download agreed: the built-in voice, the voice untouched', async () => {
  let starts = 0;
  setNepaliVoiceLoader(async () => { starts++; return nepaliVoice([]); });
  setSettings({ vocalStyle: 'clear', clearConsent: true, lyricsLang: 'auto', nepaliConsent: false });
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 31, duration: 15, lyrics: NE });
  const r = await renderSong(song);
  assert.deepEqual(r.vocal, { style: 'clear', used: 'synth', retry: false });
  assert.equal(starts, 0, 'nothing downloaded');
});

test('Nepali lyrics with the voice: the clear lead; Lyrics language is part of the render', async () => {
  const log = [];
  let starts = 0;
  setNepaliVoiceLoader(async ({ setProgress }) => { starts++; setProgress(1, 2); return nepaliVoice(log); });
  setSettings({ vocalStyle: 'clear', clearConsent: true, lyricsLang: 'auto', nepaliConsent: true });
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 32, duration: 15, lyrics: NE, voice: 'male' });
  const progress = [];
  const r = await renderSong(song, { onProgress: (v) => progress.push(v) });
  assert.deepEqual(r.vocal, { style: 'clear', used: 'clear', retry: false });
  assert.ok(isNepaliVoiceReady('male') && !isNepaliVoiceReady('female'), 'only the voice the song needs');
  assert.ok(log.length === 2 && log.every((t) => /[\u0900-\u097F]/.test(t)));
  assert.equal(progress.at(-1), 1);
  assert.equal(await renderSong(song), r, 'cached');
  // English chosen mid-session: rendered again, the Devanagari goes to the synth.
  setSettings({ lyricsLang: 'en' });
  const e = await renderSong(song);
  assert.notEqual(e, r);
  assert.deepEqual(e.vocal, { style: 'clear', used: 'synth', retry: false, lang: 'en' });
  // Back to Nepali: the Nepali voice again (its speech is cached).
  setSettings({ lyricsLang: 'ne' });
  const n = await renderSong(song);
  assert.equal(n.vocal.used, 'clear');
  assert.equal(n.vocal.lang, 'ne');
  assert.equal(log.length, 2, 'nothing spoken again');
  assert.equal(starts, 1);
  // Romanized Nepali with Lyrics language Nepali.
  const rom = await renderSong(makeSong({ genre: 'pop', engine: 'lite', seed: 33, duration: 15, lyrics: '[Verse]\nma timilai maya garchhu', voice: 'male' }));
  assert.equal(rom.vocal.used, 'clear');
  assert.ok(log.includes('म तिमीलाई माया गर्छु'));
  setSettings({ lyricsLang: 'auto' });
});

test('two renders at once and a cancelled render', async () => {
  const log = [];
  setNepaliVoiceLoader(async () => nepaliVoice(log));
  setSettings({ vocalStyle: 'clear', clearConsent: true, lyricsLang: 'auto', nepaliConsent: true });
  const a = makeSong({ genre: 'pop', engine: 'lite', seed: 34, duration: 15, lyrics: NE });
  const b = makeSong({ genre: 'pop', engine: 'lite', seed: 35, duration: 15, lyrics: NE, voice: 'male' });
  const [x, y] = await Promise.all([renderSong(a), renderSong(b)]);
  assert.equal(x.vocal.used, 'clear');
  assert.equal(y.vocal.used, 'clear');
  const c = makeSong({ genre: 'pop', engine: 'lite', seed: 36, duration: 15, lyrics: '[Verse]\nहिमाल पहाड तराई' });
  const ctl = new AbortController();
  const p = renderSong(c, { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
  assert.equal((await renderSong(c)).vocal.used, 'clear');
});

test('a Nepali voice that can not load: the built-in voice, sung again once it is ready', async () => {
  let fail = true;
  const log = [];
  setNepaliVoiceLoader(async () => { if (fail) { const e = new Error('its files could not be downloaded'); e.code = 'failed'; throw e; } return nepaliVoice(log); });
  setSettings({ vocalStyle: 'clear', clearConsent: true, lyricsLang: 'auto', nepaliConsent: true });
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 37, duration: 15, lyrics: NE });
  const r = await renderSong(song);
  assert.deepEqual(r.vocal, { style: 'clear', used: 'synth', retry: true });
  assert.equal(await renderSong(song), r, 'the fallback is kept while the voice is missing');
  // The voice loads later (the user pressed retry): the song is sung again.
  fail = false;
  const { resetNepaliVoice, loadNepaliVoice } = await import('../js/audio/nepali-voice.js');
  resetNepaliVoice();
  await loadNepaliVoice('female');
  assert.equal(cached(song.id), null, 'the fallback was dropped');
  const again = await renderSong(song);
  assert.equal(again.vocal.used, 'clear');
  setSettings({ vocalStyle: 'synth', nepaliConsent: false });
  setNepaliVoiceLoader(null);
});
