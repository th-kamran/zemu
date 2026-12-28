// User settings kept in localStorage.
const KEY = 'zecomposer.settings';
const DEFAULTS = {
  artist: '',
  engine: 'studio',
  mp3kbps: 192,
  versions: 2,
  aiUrl: 'http://127.0.0.1:8765',
  aiToken: '',
  aiEnabled: false,
  sfxAi: false,
  // Lead vocal: 'synth' (the built-in formant voice) or 'clear' (Clear
  // words: a text-to-speech voice tuned onto the melody). 'clear' needs
  // clearConsent, given when the user agrees to its one-time download.
  vocalStyle: 'synth',
  clearConsent: false,
  // Clear words: which voice sings the lyrics ('auto': Nepali for
  // Devanagari and romanized Nepali, English for the rest; 'en'; 'ne'), and
  // whether the user agreed to the Nepali voice's one-time download.
  lyricsLang: 'auto',
  nepaliConsent: false,
  // Voice studio: 'builtin' or 'mine' (sing in the user's own matched voice,
  // used only while a voice profile exists), and whether to also ask the
  // local AI server for a real clone.
  singIn: 'builtin',
  voiceClone: false,
};

let cache = null;
export function getSettings() {
  if (cache) return cache;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
  cache = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (typeof saved[k] === typeof DEFAULTS[k]) cache[k] = saved[k];
  cache.versions = Math.min(2, Math.max(1, cache.versions | 0));
  cache.mp3kbps = [128, 192, 256, 320].includes(cache.mp3kbps) ? cache.mp3kbps : 192;
  if (cache.vocalStyle !== 'clear') cache.vocalStyle = 'synth';
  if (!['auto', 'en', 'ne'].includes(cache.lyricsLang)) cache.lyricsLang = 'auto';
  if (cache.singIn !== 'mine') cache.singIn = 'builtin';
  return cache;
}
export function setSettings(patch) {
  cache = { ...getSettings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode */ }
  return cache;
}
