// Clear words lead vocal: pitch tracking, PSOLA pitch/time mapping, syllable
// splitting and the whole-song lead, with a fake text-to-speech voice made
// of synthetic vowels (the real model can't be downloaded in tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyse, medianPitch, fitToNote, resample, pitchMarks } from '../js/audio/psola.js';
import {
  splitSyllables, syllableParts, renderClearLead, createSpeechCache, leadLines, leadTrack,
  isLatinText, speechText, voiceIdFor, noteHz, activeRms, SYNTH_LEAD_RMS,
} from '../js/audio/clear-voice.js';
import { compose } from '../js/core/composer.js';
import { syllables } from '../js/core/lyrics.js';
import { midiToFreq } from '../js/core/theory.js';
import { isAbortError } from '../js/audio/render-queue.js';

const SR = 24000;

// A vowel: a glottal pulse train through two resonances, with soft edges.
function vowel(f0, sec, { sr = SR, amp = 0.05, formants = [[700, 80], [1200, 100]], glide = 0 } = {}) {
  const n = Math.round(sec * sr), x = new Float32Array(n);
  const st = formants.map(() => [0, 0]);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (f0 * (1 + glide * (i / n))) / sr;
    let s = 0;
    if (ph >= 1) { ph -= 1; s = 1; }
    let y = 0;
    formants.forEach(([f, bw], k) => {
      const r = Math.exp((-Math.PI * bw) / sr), c = 2 * r * Math.cos((2 * Math.PI * f) / sr);
      const v = s + c * st[k][0] - r * r * st[k][1];
      st[k][1] = st[k][0]; st[k][0] = v; y += v;
    });
    const edge = Math.min(1, i / (0.012 * sr), (n - i) / (0.012 * sr));
    x[i] = y * amp * edge;
  }
  return x;
}
function noise(sec, amp = 0.02, seed = 1) {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; x[i] = ((s / 2 ** 32) * 2 - 1) * amp * Math.min(1, i / 60, (n - i) / 60); }
  return x;
}
function concat(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const silence = (sec) => new Float32Array(Math.round(sec * SR));

// A fake voice: each syllable is a vowel (with a noise burst for a starting
// consonant), syllables close together, words a little apart.
function fakeSpeech(text) {
  const parts = [silence(0.08)];
  let k = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    for (const syl of syllables(word)) {
      if (/^[^aeiouy]/.test(syl)) parts.push(noise(0.04, 0.02, ++k));
      parts.push(vowel(170 + (k % 5) * 12, 0.09 + 0.012 * syl.length, { formants: [[600 + (k % 3) * 150, 80], [1300, 100]] }));
      parts.push(silence(0.012));
      k++;
    }
    parts.push(silence(0.05));
  }
  parts.push(silence(0.1));
  return concat(parts);
}
function fakeTts(log = []) {
  const fn = async (text, { voice }) => { log.push({ text, voice }); await new Promise((r) => setImmediate(r)); return { audio: fakeSpeech(text), sampleRate: SR }; };
  fn.log = log;
  return fn;
}

// ---------- pitch and PSOLA ----------
test('pitch tracking finds the pitch of synthetic vowels', () => {
  for (const f of [90, 150, 220, 330, 440]) {
    const p = medianPitch(vowel(f, 0.3), SR);
    assert.ok(Math.abs(p - f) / f < 0.01, `${f} Hz read as ${p}`);
  }
  assert.equal(medianPitch(noise(0.3), SR), 0, 'noise has no pitch');
});

test('PSOLA: stretches a vowel to a long note at a new pitch, exact length', () => {
  const v = vowel(150, 0.2);
  const an = analyse(v, SR);
  for (const [sec, hz] of [[0.8, 330], [1.6, 262], [0.5, 196], [2.5, 440]]) {
    const n = Math.round(sec * SR);
    const out = fitToNote(v, an, 0, v.length, n, () => hz);
    assert.equal(out.length, n);
    const p = medianPitch(out, SR);
    assert.ok(Math.abs(p - hz) / hz < 0.015, `${hz} Hz note sung at ${p}`);
    // No gaps: every 50 ms window in the middle has sound.
    for (let s = Math.round(0.02 * SR); s + 1200 < n - Math.round(0.02 * SR); s += 1200) {
      let e = 0; for (let i = s; i < s + 1200; i++) e += out[i] * out[i];
      assert.ok(Math.sqrt(e / 1200) > 0.003, `silent stretch at ${s / SR}s`);
    }
  }
});

test('PSOLA: squeezes a long vowel into a short note and shifts down', () => {
  const v = vowel(220, 0.4);
  const an = analyse(v, SR);
  const out = fitToNote(v, an, 0, v.length, Math.round(0.1 * SR), () => 110);
  assert.equal(out.length, 2400);
  const p = medianPitch(out, SR);
  assert.ok(Math.abs(p - 110) / 110 < 0.02, `110 Hz note sung at ${p}`);
});

test('PSOLA keeps the loudness of the input', () => {
  const v = vowel(160, 0.25, { amp: 0.04 });
  const an = analyse(v, SR);
  const out = fitToNote(v, an, 0, v.length, SR, () => 300);
  const rms = (x) => Math.sqrt(x.reduce((s, a) => s + a * a, 0) / x.length);
  assert.ok(Math.abs(rms(out) / rms(v) - 1) < 0.15, `${rms(out)} vs ${rms(v)}`);
});

test('pitch marks fall one period apart on a vowel', () => {
  const v = vowel(200, 0.2);
  const an = analyse(v, SR);
  const m = pitchMarks(v, an, 600, 4200);
  const gaps = m.slice(1).map((x, i) => x.pos - m[i].pos);
  const med = gaps.sort((a, b) => a - b)[gaps.length >> 1];
  assert.ok(Math.abs(med - SR / 200) <= 2, `period ${med}`);
});

test('resample: length and pitch survive 24 kHz to 44.1 kHz', () => {
  const v = vowel(200, 0.3);
  const up = resample(v, SR, 44100);
  assert.equal(up.length, Math.round(v.length * 44100 / SR));
  const p = medianPitch(up, 44100);
  assert.ok(Math.abs(p - 200) < 2, `${p}`);
});

test('a sung note scoops into its pitch and adds vibrato only on long notes', () => {
  const short = noteHz(69, 0.2), long = noteHz(69, 2);
  assert.ok(short(0) < 440 && Math.abs(short(0.1) - 440) < 1e-9);
  const vals = []; for (let t = 0.6; t < 1.4; t += 0.01) vals.push(long(t));
  assert.ok(Math.max(...vals) > 441 && Math.min(...vals) < 439 && Math.max(...vals) < 445);
});

// ---------- syllable splitting ----------
test('splits a spoken line at the gaps between syllables', () => {
  const durs = [0.12, 0.25, 0.08, 0.18, 0.3];
  const parts = [silence(0.1)];
  const truth = [];
  let t = 0.1;
  for (const d of durs) { parts.push(vowel(180, d)); truth.push([t, t + d]); t += d; parts.push(silence(0.03)); t += 0.03; }
  parts.push(silence(0.1));
  const x = concat(parts);
  const an = analyse(x, SR);
  const segs = splitSyllables(an, durs.length);
  assert.equal(segs.length, durs.length);
  for (let i = 0; i < durs.length; i++) {
    const [a, b] = segs[i].map((s) => s / SR);
    assert.ok(a <= truth[i][0] + 0.02 && b >= truth[i][1] - 0.02, `syllable ${i}: ${a.toFixed(3)}-${b.toFixed(3)} vs ${truth[i].map((v) => v.toFixed(3))}`);
  }
  // Back to back, in order.
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i][0], segs[i - 1][1]);
});

test('splitting uses loudness dips when syllables run together', () => {
  // One continuous vowel whose loudness dips four times.
  const n = Math.round(1.0 * SR);
  const base = vowel(160, 1.0, { amp: 0.06 });
  const dips = [0.2, 0.45, 0.6, 0.8];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let g = 1;
    for (const d of dips) g = Math.min(g, 0.08 + 0.92 * Math.min(1, Math.abs(t - d) / 0.03));
    base[i] *= g;
  }
  const an = analyse(base, SR);
  const segs = splitSyllables(an, 5);
  assert.equal(segs.length, 5);
  for (let i = 0; i < 4; i++) {
    const b = segs[i][1] / SR;
    assert.ok(Math.abs(b - dips[i]) < 0.03, `boundary ${i} at ${b.toFixed(3)}, dip at ${dips[i]}`);
  }
});

test('splitting gives exactly the note count, even past the syllables spoken', () => {
  const x = concat([silence(0.05), vowel(180, 0.2), silence(0.03), vowel(180, 0.2), silence(0.05)]);
  const an = analyse(x, SR);
  for (const n of [1, 2, 3, 7, 40]) {
    const segs = splitSyllables(an, n);
    assert.equal(segs.length, n);
    for (const [a, b] of segs) assert.ok(b > a, 'every piece has length');
  }
  assert.deepEqual(splitSyllables(an, 0), []);
  assert.equal(splitSyllables(analyse(new Float32Array(0), SR), 3).length, 0);
});

test('a syllable keeps its consonant before the vowel apart from the vowel', () => {
  const x = concat([silence(0.05), noise(0.06, 0.03), vowel(180, 0.2), silence(0.05)]);
  const an = analyse(x, SR);
  const [seg] = splitSyllables(an, 1);
  const p = syllableParts(an, seg);
  assert.ok(p.core, 'has a voiced core');
  const vStart = (0.05 + 0.06) * SR;
  assert.ok(Math.abs(p.core[0] - vStart) < 0.025 * SR, `core starts at ${p.core[0] / SR}`);
  assert.ok(p.onset[1] - p.onset[0] > 0.03 * SR, 'consonant kept');
  // Noise only: nothing to hold, said as it is.
  const s = concat([silence(0.05), noise(0.1, 0.03), silence(0.05)]);
  const an2 = analyse(s, SR);
  assert.equal(syllableParts(an2, splitSyllables(an2, 1)[0]).core, null);
});

// ---------- text ----------
test('speech text and script checks', () => {
  assert.equal(speechText('Hold me (oh yeah)'), 'Hold me');
  assert.equal(speechText('You & me [la]'), 'You and me la');
  assert.ok(isLatinText('Café, señor, naïve'));
  assert.ok(!isLatinText('मेरा दिल'));
  assert.ok(!isLatinText('love मेरा'));
  assert.ok(!isLatinText('123 !!'), 'no letters at all');
  assert.equal(voiceIdFor('male'), 'am_michael');
  assert.equal(voiceIdFor('female'), 'af_heart');
  assert.equal(voiceIdFor('anything'), 'af_heart');
});

// ---------- whole songs ----------
const LYRICS = '[Verse]\nWalking down the open road\nSinging every word I know\n\n[Chorus]\nHold on (oh yeah)\nHold on to the light\n\n[Chorus]\nHold on (oh yeah)\nHold on to the light';
const spec = (extra = {}) => ({ genre: 'pop', mood: 'happy', seed: 7, bpm: 96, lyrics: LYRICS, voice: 'female', ...extra });
const lengthFor = (score, sr) => Math.ceil((score.seconds + 0.05 + 3) * sr);

test('lead lines: the lead notes of each lyric line, ad-libs left out', () => {
  const score = compose(spec());
  const lines = leadLines(score);
  const lead = leadTrack(score);
  assert.ok(lead && !lead.harmony && !lead.adlib);
  assert.equal(lines.reduce((n, l) => n + l.notes.length, 0), lead.notes.length, 'every lead note in one line');
  assert.ok(lines.some((l) => l.say === 'Hold on'), 'ad-lib not spoken by the lead');
  for (const l of lines) for (let i = 1; i < l.notes.length; i++) assert.ok(l.notes[i].t >= l.notes[i - 1].t);
});

test('the clear lead is one buffer at the render rate, each note at its pitch', async () => {
  const score = compose(spec());
  const sr = 44100;
  const length = lengthFor(score, sr);
  const tts = fakeTts();
  const progress = [];
  const out = await renderClearLead(score, { tts, sampleRate: sr, length, cache: createSpeechCache(), onProgress: (v) => progress.push(v) });
  assert.equal(out.samples.length, length);
  assert.equal(out.synthNotes.size, 0);
  assert.ok(out.clearLines > 0 && out.clearLines === out.lines);
  assert.ok(progress.length > 2 && progress.at(-1) === 1);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] >= progress[i - 1]);
  // Each distinct line is spoken once, with the female voice.
  const unique = new Set(leadLines(score).map((l) => l.say));
  assert.equal(tts.log.length, unique.size);
  assert.ok(tts.log.every((c) => c.voice === 'af_heart'));
  // Long notes are sung at their pitch.
  let checked = 0;
  for (const l of leadLines(score)) for (const n of l.notes) {
    if (n.d < 0.45) continue;
    const a = Math.round((n.t + 0.12) * sr), b = Math.round((n.t + n.d - 0.12) * sr);
    const p = medianPitch(out.samples.subarray(a, b), sr, { fmax: 1100 });
    const want = midiToFreq(n.m);
    assert.ok(Math.abs(p - want) / want < 0.03, `note ${n.m} (${want.toFixed(1)} Hz) sung at ${p.toFixed(1)} Hz`);
    checked++;
  }
  assert.ok(checked >= 3, `checked ${checked} long notes`);
  // Silence before the first line and after the last.
  const first = leadLines(score)[0].notes[0].t;
  let pre = 0; for (let i = 0; i < Math.round((first - 0.1) * sr); i++) pre = Math.max(pre, Math.abs(out.samples[i]));
  assert.ok(pre < 1e-6, 'nothing before the first note');
  let peak = 0; for (const v of out.samples) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak > 0.05 && peak <= 0.98, `peak ${peak}`);
  // Played at a gain that makes it as loud as the built-in lead.
  const loud = activeRms(out.samples, sr) * out.gain;
  assert.ok(Math.abs(loud / SYNTH_LEAD_RMS - 1) < 0.15, `played at RMS ${loud}`);
});

test('a second render speaks nothing again; another voice speaks again', async () => {
  const cache = createSpeechCache();
  const score = compose(spec());
  const tts = fakeTts();
  await renderClearLead(score, { tts, sampleRate: 24000, cache });
  const n = tts.log.length;
  await renderClearLead(score, { tts, sampleRate: 24000, cache });
  assert.equal(tts.log.length, n, 'cached by text and voice');
  await renderClearLead(compose(spec({ voice: 'male' })), { tts, voice: 'male', sampleRate: 24000, cache });
  assert.ok(tts.log.length > n && tts.log.slice(n).every((c) => c.voice === 'am_michael'));
});

test('two renders at once share the speaking', async () => {
  const cache = createSpeechCache();
  const score = compose(spec());
  const tts = fakeTts();
  const [a, b] = await Promise.all([
    renderClearLead(score, { tts, sampleRate: 24000, cache }),
    renderClearLead(score, { tts, sampleRate: 24000, cache }),
  ]);
  assert.equal(tts.log.length, new Set(leadLines(score).map((l) => l.say)).size);
  assert.deepEqual(a.samples.length, b.samples.length);
  let diff = 0; for (let i = 0; i < a.samples.length; i += 97) diff = Math.max(diff, Math.abs(a.samples[i] - b.samples[i]));
  assert.ok(diff < 1e-6, 'same result');
});

test('aborting stops the clear lead with an AbortError and speaks no more lines', async () => {
  const score = compose(spec({ lyrics: Array.from({ length: 12 }, (_, i) => `Line number ${i} of the long song`).join('\n') }));
  const c = new AbortController();
  const tts = fakeTts();
  const wrapped = async (text, o) => { if (tts.log.length === 2) c.abort(); return tts(text, o); };
  await assert.rejects(renderClearLead(score, { tts: wrapped, sampleRate: 24000, signal: c.signal, cache: createSpeechCache() }), isAbortError);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(tts.log.length <= 3, `spoke ${tts.log.length} lines`);
  await assert.rejects(renderClearLead(score, { tts, sampleRate: 24000, signal: AbortSignal.abort() }), isAbortError);
});

test('Devanagari lyrics are left to the built-in voice; mixed lyrics only their own lines', async () => {
  const hindi = compose(spec({ lyrics: '[Verse]\nमेरा दिल तेरा है\nतेरे बिना कुछ नहीं' }));
  const tts = fakeTts();
  const out = await renderClearLead(hindi, { tts, sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(out.samples, null);
  assert.equal(tts.log.length, 0, 'nothing spoken');
  assert.equal(out.synthNotes.size, leadTrack(hindi).notes.length);
  assert.ok(out.skipped.script > 0);

  const mixed = compose(spec({ lyrics: '[Verse]\nमेरा दिल तेरा है\nWalking down the open road' }));
  const m = await renderClearLead(mixed, { tts, sampleRate: 24000, cache: createSpeechCache() });
  assert.ok(m.samples && m.clearLines === 1 && m.skipped.script === 1);
  const hindiLine = leadLines(mixed).find((l) => !l.latin);
  for (const n of hindiLine.notes) assert.ok(m.synthNotes.has(n.note));
  assert.ok(tts.log.every((c) => isLatinText(c.text)));
});

test('a line the voice says nothing for goes to the built-in voice', async () => {
  const score = compose(spec());
  const quiet = async (text) => ({ audio: text.startsWith('Hold') ? new Float32Array(2400) : fakeSpeech(text), sampleRate: SR });
  const out = await renderClearLead(score, { tts: quiet, sampleRate: 24000, cache: createSpeechCache() });
  assert.ok(out.skipped.silent > 0 && out.samples);
  for (const l of leadLines(score)) if (l.say.startsWith('Hold')) for (const n of l.notes) assert.ok(out.synthNotes.has(n.note));
});

test('a voice that fails makes the clear lead fail (the caller falls back)', async () => {
  const score = compose(spec());
  await assert.rejects(renderClearLead(score, { tts: async () => { throw new Error('offline'); }, sampleRate: 24000, cache: createSpeechCache() }), /offline/);
  await assert.rejects(renderClearLead(score, { sampleRate: 24000 }), /No voice/);
});

test('very long lines are spoken in pieces; the speech cache is bounded by memory', async () => {
  const words = Array.from({ length: 70 }, (_, i) => ['love', 'light', 'run', 'away', 'tonight'][i % 5]).join(' ');
  const score = compose(spec({ lyrics: `[Verse]\n${words}\nshort line here` }));
  const tts = fakeTts();
  const cache = createSpeechCache({ maxBytes: 200 * 1024 });
  const out = await renderClearLead(score, { tts, sampleRate: 24000, cache });
  assert.ok(out.samples);
  assert.ok(tts.log.length >= 3, 'the long line in pieces');
  assert.ok(tts.log.every((c) => c.text.length <= 200));
  assert.ok(cache.bytes <= 200 * 1024 || cache.size === 1, `cache holds ${cache.bytes} bytes in ${cache.size} lines`);
});

test('an empty or instrumental score gives no clear lead', async () => {
  const inst = compose({ genre: 'pop', seed: 3, instrumental: true });
  const tts = fakeTts();
  const out = await renderClearLead(inst, { tts, sampleRate: 24000 });
  assert.equal(out.samples, null);
  assert.equal(tts.log.length, 0);
});
