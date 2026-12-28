// Voice studio: the pitch tracker on synthetic tones, the formant estimate,
// the level check, fitting a melody into the user's range, the PDF line and
// saving / deleting the voice profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yinTrack, analyseTake, describeProfile, isBlocking, hzToMidi, noteName, downsample, estimateFormants, ANALYSIS_RATE } from '../js/audio/voice-analysis.js';
import { fitShift, applyVoiceFit, insideShare, fitRange } from '../js/core/voice-fit.js';
import { compose } from '../js/core/composer.js';
import { getVoiceProfile, saveVoiceProfile, deleteVoiceProfile, onVoiceChange, knownVoiceId, newVoiceId, _resetVoiceCache } from '../js/store/voice.js';
import { certificatePdf } from '../js/export/pdf.js';
import { makeSong, songTags, usesVoiceProfile, scoreFor } from '../js/ui/songs.js';

const SR = 48000;
function tone(freqAt, seconds, { sr = SR, amp = 0.4, harmonics = 1 } = {}) {
  const x = new Float32Array(Math.round(seconds * sr));
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    ph += (2 * Math.PI * freqAt(i / sr)) / sr;
    let v = 0;
    for (let k = 1; k <= harmonics; k++) v += Math.sin(k * ph) / k;
    x[i] = amp * v;
  }
  return x;
}
// A buzzy "voice": a pulse train at f0 through two resonances (F1, F2).
function vowel(f0, seconds, f1, f2, sr = 16000) {
  const n = Math.round(seconds * sr);
  const src = new Float32Array(n);
  const period = sr / f0;
  for (let t = 0; t < n; t += period) src[Math.round(t)] = 1;
  const res = (x, f, bw) => {
    const r = Math.exp((-Math.PI * bw) / sr), c = 2 * r * Math.cos((2 * Math.PI * f) / sr), d = -r * r;
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[i] + c * (y[i - 1] || 0) + d * (y[i - 2] || 0);
    return y;
  };
  const y = res(res(src, f1, 80), f2, 120);
  let p = 0; for (const v of y) p = Math.max(p, Math.abs(v));
  for (let i = 0; i < y.length; i++) y[i] *= 0.4 / p;
  return y;
}

test('YIN finds the pitch of pure and buzzy tones from 80 Hz to 800 Hz', () => {
  for (const f of [82.4, 110, 196, 261.6, 440, 784]) {
    for (const harmonics of [1, 6]) {
      const x = downsample(tone(() => f, 1, { harmonics }), SR, ANALYSIS_RATE);
      const tr = yinTrack(x, ANALYSIS_RATE);
      const voiced = [...tr.f0].filter((v) => v > 0).sort((a, b) => a - b);
      assert.ok(voiced.length > tr.frames * 0.8, `${f} Hz x${harmonics}: voiced ${voiced.length}/${tr.frames}`);
      const med = voiced[voiced.length >> 1];
      assert.ok(Math.abs(hzToMidi(med) - hzToMidi(f)) < 0.25, `${f} Hz x${harmonics}: got ${med.toFixed(1)} Hz`);
    }
  }
});

test('YIN calls noise and silence unvoiced', () => {
  const noise = new Float32Array(ANALYSIS_RATE);
  let s = 1;
  for (let i = 0; i < noise.length; i++) { s = (s * 16807) % 2147483647; noise[i] = (s / 2147483647 - 0.5) * 0.5; }
  const tr = yinTrack(noise, ANALYSIS_RATE);
  assert.ok([...tr.f0].filter((v) => v > 0).length < tr.frames * 0.2);
  const quiet = yinTrack(new Float32Array(ANALYSIS_RATE), ANALYSIS_RATE);
  assert.equal([...quiet.f0].filter((v) => v > 0).length, 0);
});

test('a sliding sung take gives its range, base voice and plain words', () => {
  // 18 s gliding A2 (110 Hz) to A3 (220 Hz) and back, with harmonics.
  const lo = 110, hi = 220;
  const x = tone((t) => lo * Math.pow(hi / lo, 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 6)), 18, { harmonics: 5 });
  const a = analyseTake(x, SR);
  assert.equal(isBlocking(a), false, JSON.stringify(a.issues));
  assert.ok(a.lowMidi >= hzToMidi(lo) - 1 && a.lowMidi <= hzToMidi(lo) + 2, `low ${a.lowMidi}`);
  assert.ok(a.highMidi <= hzToMidi(hi) + 1 && a.highMidi >= hzToMidi(hi) - 2, `high ${a.highMidi}`);
  assert.equal(a.base, 'male');
  assert.ok(a.formantScale >= 0.85 && a.formantScale <= 1.2);
  const words = describeProfile(a);
  assert.match(words[0], /^Your comfortable range: [A-G]#?\d to [A-G]#?\d$/);
  assert.deepEqual(a.issues, []);
  // A higher voice gets the higher base.
  assert.equal(analyseTake(tone(() => 262, 16, { harmonics: 5 }), SR).base, 'female');
});

test('the formant estimate lands near the true resonances', () => {
  const x = vowel(120, 2, 700, 1200);
  const starts = [];
  for (let s = 0; s + 480 < x.length; s += 320) starts.push(s);
  const fm = estimateFormants(x, 16000, starts);
  assert.ok(Math.abs(fm.f1 - 700) / 700 < 0.15, `F1 ${fm.f1}`);
  assert.ok(Math.abs(fm.f2 - 1200) / 1200 < 0.15, `F2 ${fm.f2}`);
});

test('the level check blocks silent and short takes and warns about quiet and clipped ones', () => {
  const codes = (a) => a.issues.map((i) => `${i.code}:${i.level}`).sort();
  assert.ok(codes(analyseTake(new Float32Array(SR * 10), SR)).includes('silent:block'));
  assert.ok(codes(analyseTake(tone(() => 200, 3, { harmonics: 4 }), SR)).includes('short:block'));
  assert.ok(codes(analyseTake(tone(() => 200, 10, { harmonics: 4 }), SR)).includes('short:warn'));
  assert.ok(codes(analyseTake(tone(() => 200, 16, { harmonics: 4, amp: 0.008 }), SR)).includes('quiet:warn'));
  const loud = tone(() => 200, 16, { harmonics: 4, amp: 3 }).map((v) => Math.max(-1, Math.min(1, v)));
  assert.ok(codes(analyseTake(loud, SR)).includes('clipped:warn'));
  assert.equal(isBlocking(analyseTake(tone(() => 200, 16, { harmonics: 4 }), SR)), false);
  assert.equal(noteName(45), 'A2');
  assert.equal(noteName(64), 'E4');
});

// ---------- range fitting ----------
const lead = (score) => score.tracks.find((t) => t.inst === 'voice' && !t.harmony && !t.adlib);

test('fitting moves the vocal line inside the range by octaves, keeping it in tune', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    for (const voice of ['female', 'male']) {
      const score = compose({ genre: 'pop', seed, voice, duration: 40, topic: 'rain' });
      for (const range of [[40, 60], [45, 64], [55, 74], [62, 80], [36, 50]]) {
        const fitted = applyVoiceFit(score, range, { allowKey: false });
        const before = insideShare(lead(score).notes, ...range);
        const after = insideShare(lead(fitted).notes, ...range);
        assert.ok(after >= before - 1e-9, `seed ${seed} ${voice} ${range}: ${before} -> ${after}`);
        const shift = fitted.voiceFit.octave;
        assert.equal(Math.abs(shift % 12), 0);
        // Band untouched; every voice track moved by the same octaves.
        for (const [i, t] of score.tracks.entries()) {
          const d = t.inst === 'voice' ? shift : 0;
          assert.deepEqual(fitted.tracks[i].notes.map((n) => n.m), t.notes.map((n) => n.m + d), `${t.id}`);
        }
      }
    }
  }
});

test('a range the melody fits keeps most notes inside, and a key change only when it helps', () => {
  const notes = [60, 62, 64, 65, 67, 69, 71, 72].map((m, i) => ({ t: i, d: 1, m }));
  assert.deepEqual(fitShift(notes, [48, 60]), { octave: -12, semis: 0, inside: 1 });
  assert.deepEqual(fitShift(notes, [60, 72]), { octave: 0, semis: 0, inside: 1 });
  // [62, 74]: octaves alone leave two notes out; two semitones up fit them all.
  const f = fitShift(notes, [62, 74]);
  assert.equal(f.inside, 1);
  assert.equal(f.octave + f.semis, 2);
  // With a key change the band moves too, drums stay.
  const score = compose({ genre: 'rock', seed: 9, voice: 'male', duration: 30 });
  const range = [53, 61];
  const fitted = applyVoiceFit(score, range);
  const k = fitted.voiceFit.semis;
  for (const [i, t] of score.tracks.entries()) {
    const d = t.inst === 'voice' ? k + fitted.voiceFit.octave : t.stem === 'drums' ? 0 : k;
    assert.deepEqual(fitted.tracks[i].notes.map((n) => n.m), t.notes.map((n) => n.m + d));
  }
  assert.ok(fitted.voiceFit.inside >= insideShare(lead(score).notes, ...range));
});

test('songs without a voice profile give exactly the same score', () => {
  for (const seed of [11, 12, 13]) {
    const spec = { genre: 'lofi', seed, duration: 30 };
    assert.deepEqual(JSON.stringify(compose(spec)), JSON.stringify(compose({ ...spec })));
    const s = compose(spec);
    assert.equal(applyVoiceFit(s, null), s);
    const inst = compose({ ...spec, instrumental: true });
    assert.equal(applyVoiceFit(inst, [40, 60]), inst);
  }
});

test('fitRange widens a narrow speaking range to an octave around its middle', () => {
  assert.deepEqual(fitRange({ lowMidi: 50.2, highMidi: 54.6, medianMidi: 52 }), [46, 58]);
  assert.deepEqual(fitRange({ lowMidi: 45.4, highMidi: 64.2, medianMidi: 53 }), [45, 65]);
  assert.equal(fitRange({ lowMidi: NaN, highMidi: NaN }), null);
  assert.equal(fitRange(null), null);
});

// ---------- profile store ----------
function profile(id = newVoiceId()) {
  return { id, createdAt: Date.now(), consent: { own: true, sentence: 'I am recording my own voice.', date: '2026-12-28' },
    take: new Blob([new Uint8Array(64)], { type: 'audio/wav' }), sampleRate: 48000,
    analysis: { duration: 18, lowMidi: 45, highMidi: 64, medianMidi: 53, comfortLow: 46, comfortHigh: 62, medianHz: 175, base: 'male', formantScale: 1.04, tiltDb: -10, issues: [] } };
}

test('the voice profile saves, reads back, and deletes', async () => {
  _resetVoiceCache();
  assert.equal(knownVoiceId(), undefined);
  assert.equal(await getVoiceProfile(), null);
  const seen = [];
  const off = onVoiceChange((p) => seen.push(p?.id || null));
  const p = profile();
  await saveVoiceProfile(p);
  assert.equal(knownVoiceId(), p.id);
  _resetVoiceCache();
  assert.equal((await getVoiceProfile()).id, p.id);
  await deleteVoiceProfile();
  assert.equal(await getVoiceProfile(), null);
  _resetVoiceCache();
  assert.equal(await getVoiceProfile(), null);
  assert.deepEqual(seen, [p.id, null]);
  off();
  // Without consent or a take, nothing is saved.
  await assert.rejects(saveVoiceProfile({ ...profile(), consent: { own: false } }));
  await assert.rejects(saveVoiceProfile({ ...profile(), take: 'not a blob' }));
  await assert.rejects(saveVoiceProfile({ ...profile(), id: '../x' }));
  assert.equal(await getVoiceProfile(), null);
});

test('a song in My voice is fitted while its profile exists, and falls back once it is deleted', async () => {
  _resetVoiceCache();
  const p = profile();
  await saveVoiceProfile(p);
  const song = makeSong({ genre: 'pop', seed: 5, duration: 30, voice: 'female', voiceProfile: p.id });
  assert.equal(usesVoiceProfile(song), true);
  assert.equal(songTags(song).some((t) => t.text === 'My voice'), true);
  const matched = await scoreFor(song);
  assert.ok(matched.voiceFit, 'fitted');
  assert.ok(insideShare(lead(matched).notes, ...fitRange(p.analysis)) >= insideShare(lead(compose(song.spec)).notes, ...fitRange(p.analysis)));
  await deleteVoiceProfile();
  const plain = await scoreFor(song);
  assert.equal(plain.voiceFit, undefined);
  assert.deepEqual(JSON.stringify(plain), JSON.stringify(compose(song.spec)));
  // Instrumentals never use it.
  assert.equal(usesVoiceProfile(makeSong({ genre: 'pop', seed: 5, instrumental: true, voiceProfile: p.id })), false);
});

test('the certificate says when the voice is matched or cloned', () => {
  const base = { title: 'Mine', createdAt: '2026-12-28T10:00:00Z', genre: 'Pop', bpm: 100, key: 0, durationSec: 60, seed: 1, engine: 'studio', songId: 'abc' };
  const text = (o) => new TextDecoder('latin1').decode(certificatePdf(o));
  assert.doesNotMatch(text(base), /Voice/);
  const m = text({ ...base, voice: "Matched to the creator's own recorded voice" });
  assert.match(m, /\(Voice\)/);
  assert.match(m, /Matched to the creator's own recorded voice/);
  assert.match(m, /with their consent/);
  assert.match(text({ ...base, voice: "Cloned with consent from the creator's own recorded voice" }), /converted/);
});
