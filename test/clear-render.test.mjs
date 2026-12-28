// Clear words in the render: renderScore plays the clear lead through the
// lead track and sings only the notes left to the built-in voice; songs.js
// falls back to the built-in voice when the Clear words voice can't load (it
// can't in Node) or the lyrics aren't in Latin letters, and never fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderScore } from '../js/audio/render.js';
import { compose } from '../js/core/composer.js';
import { leadTrack } from '../js/audio/clear-voice.js';
import { setSettings, getSettings } from '../js/store/settings.js';
import { makeSong, renderSong, vocalStyleOf } from '../js/ui/songs.js';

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

const SR = 2000;
const LYRICS = '[Verse]\nWalking down the open road\n\n[Chorus]\nHold on (oh yeah)\nHold on to the light';
const score = compose({ genre: 'pop', engine: 'lite', seed: 5, bpm: 100, lyrics: LYRICS });
const reset = () => { counts.osc = 0; counts.sources = []; counts.buffers = []; };

test('renderScore plays the clear lead and skips the built-in lead notes', async () => {
  reset();
  await renderScore(score, { sampleRate: SR });
  const synthOsc = counts.osc;
  const length = Math.ceil((score.seconds + 0.05 + 3) * SR);
  const samples = new Float32Array(length).map((_, i) => Math.sin(i / 7) * 0.1);

  reset();
  await renderScore(score, { sampleRate: SR, leadVoice: { samples, synthNotes: new Set() } });
  assert.ok(counts.osc < synthOsc, `fewer oscillators: ${counts.osc} < ${synthOsc}`);
  const mono = counts.buffers.find((b) => b.numberOfChannels === 1 && b.length === length);
  assert.ok(mono, 'the clear lead became a buffer the length of the song');
  assert.equal(mono.getChannelData(0)[100], samples[100]);
  const src = counts.sources.find((s) => s.buffer === mono);
  assert.ok(src, 'played by a buffer source');

  // Every lead note left to the built-in voice: the same oscillators as before.
  reset();
  await renderScore(score, { sampleRate: SR, leadVoice: { samples, synthNotes: new Set(leadTrack(score).notes) } });
  assert.equal(counts.osc, synthOsc);

  // No samples: exactly the built-in render.
  reset();
  await renderScore(score, { sampleRate: SR, leadVoice: { samples: null, synthNotes: new Set() } });
  assert.equal(counts.osc, synthOsc);
});

test('a clear lead longer than the song is cut to the song', async () => {
  reset();
  const length = Math.ceil((score.seconds + 0.05 + 3) * SR);
  await renderScore(score, { sampleRate: SR, leadVoice: { samples: new Float32Array(length + 5000), synthNotes: new Set() } });
  assert.ok(counts.buffers.some((b) => b.numberOfChannels === 1 && b.length === length));
});

test('songs: Clear words off by default; needs the download agreed to', () => {
  const song = makeSong({ genre: 'pop', seed: 2, lyrics: LYRICS });
  assert.equal(getSettings().vocalStyle, 'synth');
  assert.equal(vocalStyleOf(song), 'synth');
  setSettings({ vocalStyle: 'clear', clearConsent: false });
  assert.equal(vocalStyleOf(song), 'synth');
  setSettings({ vocalStyle: 'clear', clearConsent: true });
  assert.equal(vocalStyleOf(song), 'clear');
  assert.equal(vocalStyleOf(makeSong({ genre: 'pop', seed: 2, instrumental: true })), 'synth');
  setSettings({ vocalStyle: 'synth' });
});

test('songs: when the voice can not load, the song still renders with the built-in voice', async () => {
  setSettings({ vocalStyle: 'clear', clearConsent: true });
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 2, duration: 15, lyrics: '[Verse]\nHold on to the light' });
  reset();
  const progress = [];
  const r = await renderSong(song, { onProgress: (v) => progress.push(v) });
  assert.ok(r.mix && r.duration > 10, 'rendered');
  assert.deepEqual(r.vocal, { style: 'clear', used: 'synth', retry: true });
  assert.equal(progress.at(-1), 1);
  // Asked again: the cached fallback is used, no second render.
  reset();
  const again = await renderSong(song);
  assert.equal(again, r);
  assert.equal(counts.buffers.length, 0);
  // Turning Clear words off renders it again with the built-in voice.
  setSettings({ vocalStyle: 'synth' });
  const synth = await renderSong(song);
  assert.notEqual(synth, r);
  assert.equal(synth.vocal.style, 'synth');
});

test('songs: Devanagari lyrics use the built-in voice without trying a download', async () => {
  setSettings({ vocalStyle: 'clear', clearConsent: true });
  const kk = await import('../js/audio/kokoro.js');
  const before = kk.clearVoiceState();
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 4, duration: 15, lyrics: '[Verse]\nमेरा दिल तेरा है' });
  const r = await renderSong(song);
  assert.deepEqual(r.vocal, { style: 'clear', used: 'synth', retry: false });
  assert.deepEqual(kk.clearVoiceState(), before, 'the voice was not touched');
  setSettings({ vocalStyle: 'synth' });
});

test('songs: a cancelled render with Clear words on rejects with an AbortError', async () => {
  setSettings({ vocalStyle: 'clear', clearConsent: true });
  const song = makeSong({ genre: 'pop', engine: 'lite', seed: 9, duration: 15, lyrics: '[Verse]\nHold on to the light' });
  const c = new AbortController();
  const p = renderSong(song, { signal: c.signal });
  c.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
  setSettings({ vocalStyle: 'synth' });
});
