// Records the user's own voice from the microphone (Voice studio). There is
// deliberately no file upload: only a live recording can become a voice
// profile. Raw samples come through an AudioWorklet, so the take is exact
// PCM whatever codecs the browser has.
//
//   const rec = await startMic({ maxSeconds, onLevel, onTick, onAutoStop });
//   const { samples, sampleRate } = await rec.stop();   // or rec.cancel()

export class MicError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function micError(e) {
  const name = e?.name || '';
  if (e instanceof MicError) return e;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return new MicError('denied', 'Microphone access is blocked. Allow the microphone for this site in your browser’s settings (the icon next to the address), then try again.');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return new MicError('nomic', 'No microphone was found. Plug one in or choose one in your system settings, then try again.');
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return new MicError('busy', 'The microphone is in use by another app or tab, or could not start. Close the other app and try again.');
  return new MicError('failed', 'The microphone could not start' + (e?.message ? ` (${String(e.message).slice(0, 120)})` : '') + '.');
}

export function micSupported() {
  if (typeof window === 'undefined') return { ok: false, why: 'unsupported' };
  if (!window.isSecureContext) return { ok: false, why: 'insecure' };
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!navigator.mediaDevices?.getUserMedia || !AC || !('audioWorklet' in AC.prototype)) return { ok: false, why: 'unsupported' };
  return { ok: true };
}

export async function startMic({ maxSeconds = 30, onLevel, onTick, onAutoStop } = {}) {
  const sup = micSupported();
  if (!sup.ok) throw new MicError(sup.why, sup.why === 'insecure' ? 'Recording needs a secure page (https or localhost).' : 'This browser can’t record here. Try a recent Chrome, Edge, Firefox or Safari.');
  let stream;
  try {
    // Raw sound: the browser's voice-call processing changes pitch and tone.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { throw micError(e); }
  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx;
  const stopTracks = () => { for (const t of stream.getTracks()) { try { t.stop(); } catch { /* gone */ } } };
  try {
    ctx = new AC();
    await ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
    if (ctx.state === 'suspended') await ctx.resume();
  } catch (e) {
    stopTracks(); try { ctx && ctx.close(); } catch { /* ignore */ }
    throw new MicError('failed', 'The recorder could not start in this browser.');
  }
  const sr = ctx.sampleRate;
  const max = Math.round(maxSeconds * sr);
  const chunks = [];
  let total = 0, done = false, ended = null;
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'zc-mic-tap', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  let waitFlush = null;
  node.port.onmessage = (e) => {
    if (done) return;
    let c = e.data;
    if (!(c instanceof Float32Array)) return;
    if (total + c.length > max) c = c.subarray(0, max - total);
    chunks.push(c); total += c.length;
    if (onLevel) { let p = 0; for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > p) p = a; } try { onLevel(p); } catch { /* UI */ } }
    if (onTick) { try { onTick(total / sr); } catch { /* UI */ } }
    if (waitFlush) { waitFlush(); waitFlush = null; }
    if (total >= max) { finish(); if (onAutoStop) { try { onAutoStop(); } catch { /* UI */ } } }
  };
  src.connect(node);
  // The track can end by itself (the mic unplugged, permission revoked).
  for (const t of stream.getTracks()) t.addEventListener('ended', () => { if (!done) { finish(); onAutoStop && onAutoStop('ended'); } });

  function finish() {
    if (done) return ended;
    done = true;
    try { src.disconnect(); } catch { /* ignore */ }
    stopTracks();
    const out = new Float32Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    chunks.length = 0;
    try { ctx.close(); } catch { /* ignore */ }
    ended = { samples: out, sampleRate: sr };
    return ended;
  }
  return {
    sampleRate: sr,
    get seconds() { return total / sr; },
    get recording() { return !done; },
    async stop() {
      if (!done) {
        // Collect what the worklet still holds (at most 0.1 s), briefly.
        await new Promise((r) => { waitFlush = r; try { node.port.postMessage('flush'); } catch { r(); } setTimeout(r, 250); });
      }
      return finish();
    },
    cancel() { finish(); },
  };
}
