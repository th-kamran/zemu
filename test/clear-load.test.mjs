// Loading the Clear words voice: waiting with a time limit, cancelling,
// not hammering a download that just failed, and trying again after a reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadClearVoice, setClearVoiceLoader, clearVoiceState, isClearVoiceReady, resetClearVoice, onClearVoiceProgress } from '../js/audio/kokoro.js';

const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test('a slow download: the render stops waiting, the download goes on', async () => {
  const tts = async () => ({ audio: new Float32Array(10), sampleRate: 24000 });
  let starts = 0;
  setClearVoiceLoader(async ({ setProgress }) => { starts++; setProgress(30e6, 92e6); await later(120); return tts; });
  const seen = [];
  const off = onClearVoiceProgress((s) => seen.push(s.progress));
  await assert.rejects(loadClearVoice({ wait: 30 }), (e) => e.code === 'slow');
  assert.equal(clearVoiceState().loading, true);
  assert.ok(clearVoiceState().progress > 0.3 && clearVoiceState().progress < 0.4);
  assert.equal(await loadClearVoice(), tts, 'the same download finishes');
  assert.equal(starts, 1);
  assert.ok(isClearVoiceReady());
  assert.equal(clearVoiceState().progress, 1);
  assert.ok(seen.includes(1));
  off();
});

test('a cancelled wait rejects with an AbortError', async () => {
  setClearVoiceLoader(async () => { await later(100); return async () => ({}); });
  const c = new AbortController();
  const p = loadClearVoice({ signal: c.signal });
  c.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
  await assert.rejects(loadClearVoice({ signal: AbortSignal.abort() }), (e) => e.name === 'AbortError');
});

test('a failed download is not tried again at once, but is after a reset', async () => {
  let starts = 0;
  setClearVoiceLoader(async () => { starts++; const e = new Error('its model could not be downloaded'); e.code = 'failed'; throw e; });
  await assert.rejects(loadClearVoice(), /could not be downloaded/);
  await assert.rejects(loadClearVoice(), /could not be downloaded/);
  assert.equal(starts, 1, 'no second try straight away');
  assert.match(clearVoiceState().error, /could not be downloaded/);
  resetClearVoice();
  await assert.rejects(loadClearVoice());
  assert.equal(starts, 2);
});

test('the real loader fails cleanly where it can not run (Node has no CDN imports)', async () => {
  setClearVoiceLoader(null);
  await assert.rejects(loadClearVoice(), (e) => e.code === 'failed' && /could not be downloaded/.test(e.message));
});
