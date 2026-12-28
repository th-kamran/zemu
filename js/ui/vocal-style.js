// The "Vocal style" choice, shared by the Settings page and the Create
// page's Voice area: the built-in synth voice, or Clear words (a speaking
// voice tuned onto the melody, downloaded once after the user agrees).

import { h, seg, confirmDialog } from './dom.js';
import { getSettings, setSettings } from '../store/settings.js';
import { prepareClearVoice } from './songs.js';

export const VOCAL_STYLES = [['synth', 'Built-in synth'], ['clear', 'Clear words (beta)']];
const HINTS = {
  synth: 'Sings the melody on vowels. Works offline and in every language.',
  clear: 'Sings your words: a speaking voice tuned onto the melody, auto-tune style. English only. Downloads about 90 MB once.',
};

// Asks before the first download. Resolves to true when Clear words may be
// used.
export async function askForClearWords() {
  if (getSettings().clearConsent) return true;
  return confirmDialog('Download the Clear words voice? It is about 90 MB, downloaded once and kept in this browser.', { ok: 'Download (about 90 MB)' });
}

// onChange(style) is called after the setting is saved.
export function vocalStyleControl({ id = 'vocal-style', onChange } = {}) {
  const labelId = `${id}-l`;
  const hint = h('div', { class: 'hint', id: `${id}-hint` }, HINTS[getSettings().vocalStyle]);
  let control;
  const choose = async (v) => {
    if (v === 'clear' && !(await askForClearWords())) { control.set('synth'); return; }
    setSettings(v === 'clear' ? { vocalStyle: 'clear', clearConsent: true } : { vocalStyle: 'synth' });
    hint.textContent = HINTS[v];
    onChange && onChange(v);
    if (v === 'clear') prepareClearVoice().catch(() => {});
  };
  control = seg(VOCAL_STYLES, getSettings().vocalStyle, (v) => { choose(v); }, { label: 'Vocal style' });
  const wrap = h('div', { role: 'group', 'aria-labelledby': labelId, class: 'vocal-style' },
    h('span', { class: 'set-label vs-label', id: labelId }, 'Vocal style'), control, hint);
  wrap.set = (v) => { control.set(v); hint.textContent = HINTS[v] || HINTS.synth; };
  return wrap;
}
