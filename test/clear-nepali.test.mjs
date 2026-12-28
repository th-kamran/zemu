// Nepali singing in Clear words, with a fake Nepali voice made of synthetic
// vowels (the real Piper model can't be downloaded in tests): which voice
// sings which line, Devanagari and romanized lyrics, mixed songs, lines with
// no vowel syllables, Hindi, punctuation, numbers, aborting, two renders at
// once, the loader, and songs.js falling back to the built-in voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { medianPitch } from '../js/audio/psola.js';
import { renderClearLead, createSpeechCache, leadLines, leadTrack, voicelessSyllables, activeRms } from '../js/audio/clear-voice.js';
import { compose } from '../js/core/composer.js';
import { toRoman, hasDevanagari } from '../js/core/nepali.js';
import { midiToFreq } from '../js/core/theory.js';
import { isAbortError } from '../js/audio/render-queue.js';
import { loadNepaliVoice, setNepaliVoiceLoader, nepaliVoiceState, isNepaliVoiceReady, resetNepaliVoice, onNepaliVoiceProgress, nepaliDownloadMB } from '../js/audio/nepali-voice.js';

const NE_SR = 22050, EN_SR = 24000;

function vowel(f0, sec, sr, amp = 0.05) {
  const n = Math.round(sec * sr), x = new Float32Array(n);
  let ph = 0, y1 = 0, y2 = 0;
  const r = Math.exp((-Math.PI * 90) / sr), c = 2 * r * Math.cos((2 * Math.PI * 700) / sr);
  for (let i = 0; i < n; i++) {
    ph += f0 / sr;
    let e = 0;
    if (ph >= 1) { ph -= 1; e = 1; }
    const y = e + c * y1 - r * r * y2; y2 = y1; y1 = y;
    x[i] = y * amp * Math.min(1, i / (0.012 * sr), (n - i) / (0.012 * sr));
  }
  return x;
}
function noise(sec, sr, seed = 1) {
  const n = Math.round(sec * sr), x = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; x[i] = ((s / 2 ** 32) * 2 - 1) * 0.02; }
  return x;
}
const join = (parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// "Nepali speech": per word, its romanization (toRoman) gives the vowels;
// a noise burst per consonant group and a vowel per vowel group. The
// phonemes it reports are that romanization, one group per word.
function fakeNepali(log = []) {
  const fn = async (text, { voice } = {}) => {
    log.push({ text, voice });
    await new Promise((r) => setImmediate(r));
    const sr = NE_SR, parts = [new Float32Array(Math.round(0.06 * sr))];
    const words = toRoman(text).toLowerCase().split(/\s+/).filter((w) => /[a-z]/.test(w));
    let k = 0;
    for (const w of words) {
      for (const m of w.match(/[^aeiou]+|[aeiou]+/g) || []) {
        if (/[aeiou]/.test(m)) parts.push(vowel(voice === 'male' ? 120 : 200, 0.08 + 0.03 * m.length, sr));
        else if (/[a-z]/.test(m)) parts.push(noise(0.035, sr, ++k));
      }
      parts.push(new Float32Array(Math.round(0.04 * sr)));
    }
    parts.push(new Float32Array(Math.round(0.08 * sr)));
    return { audio: join(parts), sampleRate: sr, phonemes: words.join(' ') };
  };
  fn.log = log;
  return fn;
}
function fakeEnglish(log = []) {
  const fn = async (text, { voice } = {}) => {
    log.push({ text, voice });
    const parts = [new Float32Array(1200)];
    for (const w of text.toLowerCase().split(/\s+/)) for (const m of w.match(/[^aeiouy]*[aeiouy]+/g) || []) { parts.push(noise(0.03, EN_SR)); parts.push(vowel(180, 0.11, EN_SR)); }
    parts.push(new Float32Array(2400));
    return { audio: join(parts), sampleRate: EN_SR };
  };
  fn.log = log;
  return fn;
}
const spec = (lyrics, extra = {}) => ({ genre: 'pop', mood: 'happy', seed: 7, bpm: 96, lyrics, voice: 'female', ...extra });
const NE_LYRICS = '[Verse]\nम तिमीलाई माया गर्छु ।\nमेरो देश नेपाल ॥\n[Chorus]\nहिमाल पहाड तराई\nहिमाल पहाड तराई';

test('Devanagari lyrics are sung by the Nepali voice, every note', async () => {
  const score = compose(spec(NE_LYRICS));
  const ne = fakeNepali();
  const sr = 24000;
  const out = await renderClearLead(score, { voices: { ne }, sampleRate: sr, cache: createSpeechCache() });
  assert.ok(out.samples, 'sung');
  assert.equal(out.synthNotes.size, 0, 'no note left to the synth');
  assert.equal(out.sung.ne, out.lines);
  assert.equal(out.sung.en, 0);
  // Each distinct line spoken once, in Devanagari, with the female voice;
  // dandas become full stops.
  assert.equal(ne.log.length, 3, 'the repeated chorus line is spoken once');
  assert.ok(ne.log.every((c) => hasDevanagari(c.text) && c.voice === 'female' && !/[।॥]/.test(c.text)));
  assert.ok(ne.log.some((c) => c.text === 'म तिमीलाई माया गर्छु.'));
  // Long notes are sung at their pitch.
  let checked = 0;
  for (const l of leadLines(score)) {
    // A note with no vowel of its own carries the note before it.
    const dead = voicelessSyllables(l.notes, toRoman(l.speech).toLowerCase());
    for (const [i, n] of l.notes.entries()) {
    if (n.d < 0.45 || dead[i] || dead[i + 1]) continue;
    const a = Math.round((n.t + 0.12) * sr), b = Math.round((n.t + n.d - 0.12) * sr);
    const p = medianPitch(out.samples.subarray(a, b), sr, { fmax: 1100 });
    const want = midiToFreq(n.m);
    if (p > 0) { assert.ok(Math.abs(p - want) / want < 0.04, `note ${n.m} (${want.toFixed(1)} Hz) sung at ${p.toFixed(1)} Hz`); checked++; }
    }
  }
  assert.ok(checked >= 2, `checked ${checked} long notes`);
  assert.ok(activeRms(out.samples, sr) > 0.01);
});

test('romanized Nepali is sung by the Nepali voice in Devanagari', async () => {
  const score = compose(spec('[Verse]\nma timilai maya garchhu\nmero desh nepal'));
  const ne = fakeNepali();
  const en = fakeEnglish();
  const out = await renderClearLead(score, { voices: { en, ne }, sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(en.log.length, 0, 'the English voice says nothing');
  assert.deepEqual(ne.log.map((c) => c.text).sort(), ['म तिमीलाई माया गर्छु', 'मेरो देश नेपाल']);
  assert.equal(out.synthNotes.size, 0);
  // The user chose English: the English voice sings them instead.
  const en2 = fakeEnglish();
  const o2 = await renderClearLead(score, { voices: { en: en2, ne }, lang: { mode: 'en' }, sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(en2.log.length, 2);
  assert.equal(o2.sung.en, 2);
});

test('a song that mixes Nepali and English lines uses both voices', async () => {
  const lyrics = '[Verse]\nम तिमीलाई माया गर्छु\nWalking down the open road\n[Chorus]\nmero desh nepal\nHold on to the light (oh yeah)';
  const score = compose(spec(lyrics));
  const ne = fakeNepali(), en = fakeEnglish();
  const length = Math.ceil((score.seconds + 0.05 + 3) * 44100);
  const out = await renderClearLead(score, { voices: { en, ne }, sampleRate: 44100, length, cache: createSpeechCache() });
  assert.equal(out.samples.length, length);
  assert.deepEqual(out.sung, { en: 2, ne: 2 });
  assert.equal(out.synthNotes.size, 0);
  assert.deepEqual(en.log.map((c) => c.text).sort(), ['Hold on to the light', 'Walking down the open road']);
  assert.equal(en.log[0].voice, 'af_heart');
  // Every line is heard (the two voices speak at different rates).
  for (const l of leadLines(score)) {
    const a = Math.round(l.notes[0].t * 44100), b = Math.round((l.notes.at(-1).t + l.notes.at(-1).d) * 44100);
    assert.ok(activeRms(out.samples.subarray(a, b), 44100) > 0.005, `"${l.text}" is heard`);
  }
});

test('the male voice, and no Nepali voice: Nepali lines go to the synth, English is still sung', async () => {
  const lyrics = '[Verse]\nमेरो देश नेपाल\nWalking down the open road';
  const score = compose(spec(lyrics, { voice: 'male' }));
  const ne = fakeNepali();
  await renderClearLead(score, { voices: { ne, en: fakeEnglish() }, voice: 'male', sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(ne.log[0].voice, 'male');
  const out = await renderClearLead(score, { voices: { en: fakeEnglish() }, voice: 'male', sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(out.skipped.nepali, 1);
  assert.equal(out.skipped.script, 1);
  const neLine = leadLines(score).find((l) => l.lang === 'ne');
  for (const n of neLine.notes) assert.ok(out.synthNotes.has(n.note));
  assert.equal(out.sung.en, 1);
  // English chosen: Devanagari can't be said by anyone.
  const o3 = await renderClearLead(score, { voices: { en: fakeEnglish(), ne }, lang: { mode: 'en' }, sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(o3.skipped.script, 1);
  assert.equal(o3.skipped.nepali, 0);
});

test('Hindi is sung by the Nepali voice and counted for a note', async () => {
  const score = compose(spec('[Verse]\nमेरा दिल तेरा है\nतेरे बिना कुछ नहीं'));
  const out = await renderClearLead(score, { voices: { ne: fakeNepali() }, sampleRate: 24000, cache: createSpeechCache() });
  assert.equal(out.hindi, 2);
  assert.equal(out.synthNotes.size, 0);
});

test('long lines, numbers, punctuation and empty lines', async () => {
  const long = Array.from({ length: 12 }, () => 'हाम्रो प्यारो नेपाल').join(' ');
  const lyrics = `[Verse]\n${long}\n\nजय नेपाल ॥ २०८१ साल!\n।\n\n[Chorus]\n"मेरो" — देश, नेपाल?`;
  const score = compose(spec(lyrics));
  const ne = fakeNepali();
  const out = await renderClearLead(score, { voices: { ne }, sampleRate: 24000, cache: createSpeechCache() });
  assert.ok(out.samples);
  assert.equal(out.synthNotes.size, 0);
  assert.ok(ne.log.length >= 3);
  assert.ok(ne.log.every((c) => !/[0-9\u0966-\u096F।॥]/.test(c.text)), 'no digits or dandas said');
  // A long line is spoken in pieces and still sung whole.
  assert.ok(ne.log.some((c) => c.text.length <= 200) && ne.log.length > 3);
  for (const l of leadLines(score)) assert.ok(l.notes.length > 0);
});

test('syllables with no vowel are held by the note before them', () => {
  const notes = (syls, words) => syls.map((syl, i) => ({ syl, word: words[i], first: i === 0 || words[i] !== words[i - 1] }));
  // नेपाल: ने पा ल, with the ल said "nepaal".
  assert.deepEqual(voicelessSyllables(notes(['ने', 'पा', 'ल'], [0, 0, 0]), 'neːpˈaːl'), [false, false, true]);
  // A voice that keeps the final vowel (संसार "sənsaːɾə") sings it.
  assert.deepEqual(voicelessSyllables(notes(['सं', 'सा', 'र'], [0, 0, 0]), 'sənsˈaːɾə'), [false, false, false]);
  // Halanta letters never have a vowel; without phonemes, Nepali's rule.
  assert.deepEqual(voicelessSyllables(notes(['ग', 'र्', 'छु'], [0, 0, 0])), [false, true, false]);
  assert.deepEqual(voicelessSyllables(notes(['दे', 'श'], [0, 0])), [false, true]);
  assert.deepEqual(voicelessSyllables(notes(['ग', 'र्', 'छ'], [0, 0, 0])), [false, true, false], 'छ keeps its vowel');
  assert.deepEqual(voicelessSyllables(notes(['स', 'त्', 'य'], [0, 0, 0])), [false, true, false], 'after a halanta letter');
  assert.deepEqual(voicelessSyllables(notes(['म'], [0])), [false], 'a one-letter word is sung');
  assert.deepEqual(voicelessSyllables(notes(['wal', 'king'], [0, 0])), [false, false], 'Latin syllables always sung');
  // Phonemes that don't line up with the words fall back to the rule.
  assert.deepEqual(voicelessSyllables(notes(['दे', 'श'], [0, 0]), 'a b c'), [false, true]);
});

test('a held syllable sounds through the voiceless note after it', async () => {
  const score = compose(spec('[Verse]\nनेपाल नेपाल नेपाल नेपाल'));
  const out = await renderClearLead(score, { voices: { ne: fakeNepali() }, sampleRate: 24000, cache: createSpeechCache() });
  const [line] = leadLines(score);
  let heard = 0;
  for (let i = 0; i < line.notes.length; i++) {
    if (line.notes[i].syl !== 'ल') continue;
    const n = line.notes[i];
    const a = Math.round((n.t + 0.01) * 24000), b = Math.round((n.t + Math.min(n.d, 0.2) * 0.6) * 24000);
    if (b > a && activeRms(out.samples.subarray(a, b), 24000) > 0.003) heard++;
  }
  assert.ok(heard >= 3, `the vowel before ल is held into its note (${heard} of 4)`);
});

test('aborting stops the Nepali lead; two renders at once speak each line once', async () => {
  const lyrics = Array.from({ length: 10 }, (_, i) => `मेरो देश नेपाल ${'हिमाल '.repeat(i % 3 + 1)}`).join('\n');
  const score = compose(spec(lyrics));
  const c = new AbortController();
  const ne = fakeNepali();
  const wrapped = async (t, o) => { if (ne.log.length === 2) c.abort(); return ne(t, o); };
  await assert.rejects(renderClearLead(score, { voices: { ne: wrapped }, sampleRate: 24000, signal: c.signal, cache: createSpeechCache() }), isAbortError);
  assert.ok(ne.log.length <= 3);
  const cache = createSpeechCache();
  const ne2 = fakeNepali();
  const [a, b] = await Promise.all([
    renderClearLead(score, { voices: { ne: ne2 }, sampleRate: 24000, cache }),
    renderClearLead(score, { voices: { ne: ne2 }, sampleRate: 24000, cache }),
  ]);
  assert.ok(a.samples && b.samples);
  assert.equal(ne2.log.length, new Set(leadLines(score).map((l) => l.speech)).size);
  // The English and Nepali voices never share a cached line.
  const en = fakeEnglish();
  await renderClearLead(compose(spec('[Verse]\nmero desh nepal')), { voices: { en, ne: ne2 }, lang: { mode: 'en' }, sampleRate: 24000, cache });
  assert.equal(en.log.length, 1);
});

test('a Nepali voice that fails makes the clear lead fail (the caller falls back)', async () => {
  const score = compose(spec(NE_LYRICS));
  await assert.rejects(renderClearLead(score, { voices: { ne: async () => { throw new Error('offline'); } }, sampleRate: 24000, cache: createSpeechCache() }), /offline/);
});

// ---------- the loader ----------
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test('the Nepali voice loads per voice, reports progress, and is not hammered after a failure', async () => {
  const tts = async () => ({ audio: new Float32Array(10), sampleRate: NE_SR });
  const starts = [];
  setNepaliVoiceLoader(async ({ voice, setProgress }) => { starts.push(voice); setProgress(50e6, 107e6); await later(60); return tts; });
  const seen = [];
  const off = onNepaliVoiceProgress((s, v) => seen.push([v, s.progress]));
  await assert.rejects(loadNepaliVoice('female', { wait: 20 }), (e) => e.code === 'slow');
  assert.ok(nepaliVoiceState('female').loading);
  assert.ok(nepaliVoiceState('female').progress > 0.4);
  assert.equal(nepaliVoiceState('male').loading, false);
  assert.equal(await loadNepaliVoice('female'), tts);
  assert.ok(isNepaliVoiceReady('female') && !isNepaliVoiceReady('male'));
  assert.equal(await loadNepaliVoice('male'), tts);
  assert.deepEqual(starts, ['female', 'male']);
  assert.ok(seen.some(([v, p]) => v === 'female' && p === 1));
  off();
  // A cancelled wait.
  setNepaliVoiceLoader(async () => { await later(80); return tts; });
  const c = new AbortController();
  const p = loadNepaliVoice('female', { signal: c.signal });
  c.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
  // A failure is remembered until a reset.
  let n = 0;
  setNepaliVoiceLoader(async () => { n++; const e = new Error('its files could not be downloaded'); e.code = 'failed'; throw e; });
  await assert.rejects(loadNepaliVoice('male'), /could not be downloaded/);
  await assert.rejects(loadNepaliVoice('male'), /could not be downloaded/);
  assert.equal(n, 1);
  resetNepaliVoice();
  await assert.rejects(loadNepaliVoice('male'));
  assert.equal(n, 2);
  // The real loader can't run in Node (no workers): a clean failure.
  setNepaliVoiceLoader(null);
  await assert.rejects(loadNepaliVoice('female'), (e) => e.code === 'unsupported');
  assert.ok(nepaliDownloadMB('female') > nepaliDownloadMB('male'));
});
