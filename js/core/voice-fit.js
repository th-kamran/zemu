// Fitting a composed song's vocal line into the user's own range (Voice
// studio, "Sing in: My voice"). Pure functions on a finished score, so
// compose() itself never changes: a song without a voice profile gives the
// same score as always.
//
// The vocal tracks (lead, harmony, ad-libs) move together by whole octaves,
// which keeps them in tune with the band. Only when octaves alone leave a
// good part of the melody outside the range is the whole song moved to a
// nearby key as well (every pitched track by the same few semitones; drums
// stay as they are).

const OCTAVES = [-24, -12, 0, 12, 24];
const KEY_STEPS = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6];
const KEY_COST = 1.5; // percent of the melody a one-semitone key change must win

const leadOf = (score) => (score?.tracks || []).find((t) => t.inst === 'voice' && !t.harmony && !t.adlib) || null;

// How much of `notes` (by duration) lies inside [lo, hi] after `shift`.
export function insideShare(notes, lo, hi, shift = 0) {
  let all = 0, inside = 0;
  for (const n of notes) {
    const d = Math.max(0.05, n.d || 0);
    all += d;
    const m = n.m + shift;
    if (m >= lo && m <= hi) inside += d;
  }
  return all ? inside / all : 1;
}

// The best { octave, semis, inside } for the lead notes and the range
// [lo, hi]. With allowKey false only octaves are tried.
export function fitShift(notes, [lo, hi], { allowKey = true } = {}) {
  if (!notes?.length) return { octave: 0, semis: 0, inside: 1 };
  const sorted = notes.map((n) => n.m).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const centre = (lo + hi) / 2;
  let best = null;
  for (const semis of allowKey ? KEY_STEPS : [0]) {
    for (const octave of OCTAVES) {
      const shift = semis + octave;
      const inside = insideShare(notes, lo, hi, shift);
      const cost = (1 - inside) * 100 + Math.abs(semis) * KEY_COST + Math.abs(median + shift - centre) * 0.05 + Math.abs(octave) * 0.001;
      if (!best || cost < best.cost - 1e-9) best = { octave, semis, inside, cost };
    }
  }
  return { octave: best.octave, semis: best.semis, inside: Math.round(best.inside * 1000) / 1000 };
}

// A new score with the vocals moved into `range`. `fit` may be given (from
// fitShift) to reuse an earlier decision. Returns the score unchanged when
// there is no range or no lead vocal.
export function applyVoiceFit(score, range, { allowKey = true } = {}) {
  const lead = leadOf(score);
  if (!range || !lead || !lead.notes.length) return score;
  const fit = fitShift(lead.notes, range, { allowKey });
  if (!fit.octave && !fit.semis) return { ...score, voiceFit: { ...fit, range: [...range] } };
  const tracks = score.tracks.map((t) => {
    const shift = t.inst === 'voice' ? fit.octave + fit.semis : t.stem === 'drums' ? 0 : fit.semis;
    if (!shift) return t;
    return { ...t, notes: t.notes.map((n) => ({ ...n, m: n.m + shift })) };
  });
  return { ...score, tracks, voiceFit: { ...fit, range: [...range] } };
}

// The range a melody is fitted into, from a voice profile's analysis
// (js/audio/voice-analysis.js): the measured 5th to 95th percentile,
// widened around the middle to at least 12 semitones, since a short take
// rarely shows a singer's whole range. Null without a usable reading.
export function fitRange(a) {
  if (!a || !Number.isFinite(a.lowMidi) || !Number.isFinite(a.highMidi)) return null;
  let lo = Math.floor(a.lowMidi), hi = Math.ceil(a.highMidi);
  const mid = Number.isFinite(a.medianMidi) ? a.medianMidi : (lo + hi) / 2;
  if (hi - lo < 12) { lo = Math.min(lo, Math.round(mid - 6)); hi = Math.max(hi, lo + 12); }
  lo = Math.min(96, Math.max(28, lo));
  hi = Math.min(100, Math.max(lo + 6, hi));
  return [lo, hi];
}
