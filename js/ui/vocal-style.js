// The "Vocal style" choice, shared by the Settings page and the Create
// page's Voice area: the built-in synth voice, or Clear words (a speaking
// voice tuned onto the melody, downloaded once after the user agrees).
// With Clear words, "Lyrics language" picks the voice that sings the words:
// Auto, English or Nepali (a second, separate download, asked about first).

import { h, seg, confirmDialog } from './dom.js';
import { getSettings, setSettings } from '../store/settings.js';
import { prepareClearVoice, prepareNepaliVoice } from './songs.js';
import { LYRICS_LANGS } from '../core/nepali.js';
import { NEPALI, nepaliDownloadMB } from '../audio/nepali-voice.js';

export const VOCAL_STYLES = [['synth', 'Built-in synth'], ['clear', 'Clear words (beta)']];
const HINTS = {
  synth: 'Sings the melody on vowels. Works offline and in every language.',
  clear: 'Sings your words: a speaking voice tuned onto the melody, auto-tune style. English and Nepali. The English voice downloads about 90 MB once.',
};
const LANG_HINTS = {
  auto: 'Devanagari lines, and lines that look like romanized Nepali, are sung by the Nepali voice; the rest by the English voice. A style or prompt that says Nepali makes Latin lines Nepali too.',
  en: 'Every line is sung by the English voice. Lines in Devanagari use the built-in synth.',
  ne: 'Every line is sung by the Nepali voice. Type Devanagari (मेरो देश) or romanized Nepali (mero desh); "aa", "ee" and "oo" give the long vowels.',
};
const NE_SIZE = `about ${nepaliDownloadMB('female')} MB for the female voice or ${nepaliDownloadMB('male')} MB for the male one`;
const NE_LICENCE = `Both may be used commercially: the female voice is ${NEPALI.voices.female.licence} (trained on ${NEPALI.voices.female.data}; credit it), the male voice ${NEPALI.voices.male.licence}.`;

// Asks before the first download. Resolves to true when Clear words may be
// used.
export async function askForClearWords() {
  if (getSettings().clearConsent) return true;
  return confirmDialog('Download the Clear words voice? It is about 90 MB, downloaded once and kept in this browser.', { ok: 'Download (about 90 MB)' });
}

// The same for the Nepali voice. Resolves to true when it may be used.
export async function askForNepali() {
  if (getSettings().nepaliConsent) return true;
  const ok = await confirmDialog(`Download the Nepali voice? It is ${NE_SIZE}, downloaded once when a song first needs it and kept in this browser. ${NE_LICENCE}`, { ok: `Download (about ${nepaliDownloadMB('female')} MB)` });
  if (ok) setSettings({ nepaliConsent: true });
  return ok;
}

// onChange(style) is called after a setting is saved. voice() gives the
// voice (female or male) of the song being made, so that one downloads first.
export function vocalStyleControl({ id = 'vocal-style', onChange, voice } = {}) {
  const labelId = `${id}-l`;
  const hint = h('div', { class: 'hint', id: `${id}-hint` }, HINTS[getSettings().vocalStyle]);
  let control;
  const whichVoice = () => (typeof voice === 'function' && voice() === 'male' ? 'male' : 'female');
  const choose = async (v) => {
    if (v === 'clear' && !(await askForClearWords())) { control.set('synth'); return; }
    setSettings(v === 'clear' ? { vocalStyle: 'clear', clearConsent: true } : { vocalStyle: 'synth' });
    hint.textContent = HINTS[v];
    langRow.hidden = v !== 'clear';
    drawNe();
    onChange && onChange(v);
    if (v === 'clear' && getSettings().lyricsLang !== 'ne') prepareClearVoice().catch(() => {});
    if (v === 'clear' && getSettings().lyricsLang === 'ne' && getSettings().nepaliConsent) prepareNepaliVoice(whichVoice()).catch(() => {});
  };
  control = seg(VOCAL_STYLES, getSettings().vocalStyle, (v) => { choose(v); }, { label: 'Vocal style' });

  // ---------- Lyrics language ----------
  const langLabelId = `${id}-lang-l`;
  const langHint = h('div', { class: 'hint', id: `${id}-lang-hint` }, LANG_HINTS[getSettings().lyricsLang]);
  const neBox = h('div', { class: 'ne-box' });
  const getNe = async () => {
    if (!(await askForNepali())) return false;
    drawNe();
    prepareNepaliVoice(whichVoice()).catch(() => {});
    return true;
  };
  function drawNe() {
    const s = getSettings();
    neBox.replaceChildren();
    if (s.vocalStyle !== 'clear' || s.lyricsLang === 'en' || s.nepaliConsent) return;
    neBox.append(h('button', { class: 'btn btn-ghost btn-sm ne-get', type: 'button', onClick: () => { getNe(); } }, `Download the Nepali voice (about ${nepaliDownloadMB(whichVoice())} MB)`),
      h('div', { class: 'hint' }, 'Until then, Nepali lines are sung by the built-in synth.'));
  }
  let langSeg;
  langSeg = seg(LYRICS_LANGS, getSettings().lyricsLang, async (v) => {
    const before = getSettings().lyricsLang;
    if (v === 'ne' && !(await getNe())) { langSeg.set(before); return; }
    setSettings({ lyricsLang: v });
    langHint.textContent = LANG_HINTS[v];
    drawNe();
    onChange && onChange(getSettings().vocalStyle);
    if (v !== 'ne') prepareClearVoice().catch(() => {});
  }, { label: 'Lyrics language' });
  const langRow = h('div', { role: 'group', 'aria-labelledby': langLabelId, class: 'vocal-style lyrics-lang', hidden: getSettings().vocalStyle !== 'clear' },
    h('span', { class: 'set-label vs-label', id: langLabelId }, 'Lyrics language'), langSeg, langHint, neBox);
  drawNe();

  const wrap = h('div', { class: 'stack vocal-style-wrap' },
    h('div', { role: 'group', 'aria-labelledby': labelId, class: 'vocal-style' },
      h('span', { class: 'set-label vs-label', id: labelId }, 'Vocal style'), control, hint),
    langRow);
  wrap.set = (v, lang) => {
    control.set(v); hint.textContent = HINTS[v] || HINTS.synth;
    langRow.hidden = v !== 'clear';
    if (lang) { langSeg.set(lang); langHint.textContent = LANG_HINTS[lang] || LANG_HINTS.auto; }
    drawNe();
  };
  return wrap;
}
