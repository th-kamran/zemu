// Create page: Simple mode (describe the song) and Custom mode (title, style,
// your own lyrics, tempo, key...). Makes two versions per click, like most AI
// song tools, and lists them with your recent songs.

import { h, icon, mount, seg, switchEl, field, chip, toast } from '../ui/dom.js';
import { GENRES, MOODS, NOTE_NAMES, SCALES } from '../core/theory.js';
import { ENGINES, MAX_SONG_SECONDS } from '../core/composer.js';
import { parsePrompt, titleCase, looksLikeLyrics } from '../core/prompt.js';
import { writeLyrics, parseLyrics } from '../core/lyrics.js';
import { randomSeed } from '../core/rng.js';
import { makeSong, renderSong, isAbortError, cloneSongVocals } from '../ui/songs.js';
import { songRow, setNewSongHandler } from '../ui/songcard.js';
import * as player from '../ui/player.js';
import { listSongs, saveSong, wasDeleted, newId, onChange as onLibraryChange } from '../store/library.js';
import { getSettings, setSettings } from '../store/settings.js';
import { LocalAI } from '../ai/local.js';
import { vocalStyleControl } from '../ui/vocal-style.js';
import { getVoiceProfile, onVoiceChange } from '../store/voice.js';
import { fitRange } from '../core/voice-fit.js';
import { noteName } from '../audio/voice-analysis.js';

export const title = 'Create';

const IDEAS = [
  'A happy pop song about summer road trips, female vocals',
  'Chill lo-fi beat for studying on a rainy evening, instrumental',
  'Nepali folk song about the mountains at sunrise, madal and flute',
  'Dark trap beat with heavy 808s, 140 bpm, instrumental',
  'Romantic R&B slow jam about first love, male vocals',
  'Epic cinematic trailer music, instrumental',
  'Uplifting corporate background music for a product video, instrumental',
  'Energetic EDM festival anthem about dancing all night',
];

const MAX_PROMPT = 500;
const MAX_LYRICS = 6000;

// Form state survives navigation within the session.
const form = {
  mode: 'simple', prompt: '', instrumental: false, voice: 'female',
  title: '', genre: 'pop', mood: 'happy', style: '', lyrics: '', bpm: 0, key: -1, scale: '', seed: '', useAi: false,
};

export function render(root, args, state) {
  const settings = getSettings();
  form.engine = settings.engine;
  if (state?.reuse) loadFrom(state.reuse.spec);
  if (state?.reuse?.spec?.engine) form.engine = state.reuse.spec.engine;
  if (state?.prefill) Object.assign(form, state.prefill);

  // Leaving the page gives up on the renders it started (the player and
  // downloads keep their own).
  const left = new AbortController();
  const list = h('div', { class: 'song-list', 'aria-live': 'polite' });
  const rows = new Map();
  let songs = [];

  const panelBody = h('div', { class: 'stack' });
  const modeSeg = seg([['simple', 'Simple'], ['custom', 'Custom']], form.mode, (v) => { form.mode = v; drawPanel(); }, { label: 'Mode' });

  const createBtn = h('button', { class: 'btn btn-accent create-btn', type: 'button', onClick: () => create() });
  const setBtn = (busy) => {
    createBtn.disabled = !!busy;
    const n = settings.versions;
    mount(createBtn, icon('wand'), busy ? 'Composing…' : `Create ${n === 2 ? '2 songs' : 'song'}`, h('span', { class: 'credits' }, ' · free'));
  };
  setBtn(false);

  // "Sing in: Built-in voice / My voice", shown once a voice profile exists
  // (Voice studio). It lives outside drawPanel so it survives redraws.
  let profile = null;
  let cloneReady = false; // the local AI server reported voice conversion
  const singInRow = h('div', { class: 'stack' });
  let voiceField = null;
  const singingMine = () => !!profile && getSettings().singIn === 'mine';
  function drawSingIn() {
    if (voiceField) voiceField.hidden = singingMine();
    if (!profile) {
      mount(singInRow, h('div', { class: 'hint' }, 'Want songs in your own range and tone? ', h('a', { href: '#/voice' }, 'Record your voice in the Voice studio'), '.'));
      return;
    }
    const range = fitRange(profile.analysis);
    const a = profile.analysis;
    const hint = h('div', { class: 'hint', id: 'create-singin-hint' });
    const setHint = () => {
      hint.textContent = singingMine()
        ? `Matched to your recording: the melody moves into your range (${noteName(a.comfortLow)} to ${noteName(a.comfortHigh)}) and the ${a.base === 'male' ? 'lower' : 'higher'} built-in singer is tuned toward your voice. It still sounds synthetic, not like you.`
        : 'The standard built-in singer.';
    };
    setHint();
    const control = seg([['builtin', 'Built-in voice'], ['mine', 'My voice']], getSettings().singIn, (v) => {
      setSettings({ singIn: v });
      setHint();
      if (voiceField) voiceField.hidden = singingMine();
      drawClone();
    }, { label: 'Sing in' });
    const cloneBox = h('div');
    function drawClone() {
      if (!singingMine() || !cloneReady || !getSettings().aiEnabled) { cloneBox.replaceChildren(); return; }
      mount(cloneBox, switchEl('Clone with my local AI server (real clone)', getSettings().voiceClone, (v) => setSettings({ voiceClone: v })),
        h('div', { class: 'hint' }, 'After the first version is made, its vocals and your recorded take go to your own AI server (Seed-VC), which sings them in your voice. This can take minutes. Nothing goes anywhere else.'));
    }
    drawClone();
    mount(singInRow, h('div', { role: 'group', 'aria-labelledby': 'create-singin-l', class: 'vocal-style' },
      h('span', { class: 'set-label vs-label', id: 'create-singin-l' }, 'Sing in'), control, hint), range ? null : h('div', { class: 'hint' }, 'Your recording had no clear pitch reading, so the range stays as it is.'), cloneBox);
  }
  async function loadProfile() {
    profile = await getVoiceProfile().catch(() => null);
    if (!alive) return;
    drawSingIn();
    if (profile && settings.aiEnabled && !cloneReady) {
      try {
        const health = await new LocalAI(settings.aiUrl, settings.aiToken).health({ signal: left.signal });
        cloneReady = !!health.capabilities?.voice;
      } catch { cloneReady = false; }
      if (alive && cloneReady) drawSingIn();
    }
  }
  let alive = true;
  const offVoice = onVoiceChange(() => loadProfile());

  const aiRow = h('div');
  const drawAi = () => {
    if (!settings.aiEnabled) { aiRow.replaceChildren(); form.useAi = false; return; }
    mount(aiRow, switchEl('Use my local AI server (real AI vocals)', form.useAi, (v) => { form.useAi = v; }),
      h('div', { class: 'hint' }, 'Sends this song to the AI server you set in Settings. Falls back to the built-in engine if it is not running.'));
  };

  function drawPanel() {
    modeSeg.set(form.mode);
    const voiceSeg = seg([['female', 'Female'], ['male', 'Male']], form.voice, (v) => { form.voice = v; }, { label: 'Voice' });
    voiceField = field('Voice', voiceSeg);
    voiceField.hidden = singingMine();
    const voiceWrap = h('div', { hidden: form.instrumental, class: 'stack' }, singInRow, voiceField, vocalStyleControl({ id: 'create-vocal-style', voice: () => form.voice }));
    const instSwitch = switchEl('Instrumental (no vocals)', form.instrumental, (v) => { form.instrumental = v; voiceWrap.hidden = v; if (lyricsWrap) lyricsWrap.hidden = v; });
    const engineSeg = seg(Object.entries(ENGINES).map(([k, e]) => [k, e.name.replace('ZE-1 ', '')]), form.engine, (v) => { form.engine = v; setSettings({ engine: v }); engineNote.textContent = ENGINES[v].note; }, { label: 'Engine' });
    const engineNote = h('div', { class: 'hint' }, ENGINES[form.engine].note);
    let lyricsWrap = null;

    if (form.mode === 'simple') {
      const ta = h('textarea', { class: 'input', rows: 4, maxlength: MAX_PROMPT, placeholder: 'A song about… (style, mood, instruments, tempo, voice)', 'aria-label': 'Describe your song', value: form.prompt });
      const counter = h('div', { class: 'counter' }, `${form.prompt.length}/${MAX_PROMPT}`);
      ta.addEventListener('input', () => { form.prompt = ta.value.slice(0, MAX_PROMPT); counter.textContent = `${form.prompt.length}/${MAX_PROMPT}`; });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) create(); });
      // Your own lyrics, sung as written. Lyrics pasted into the description
      // box land here instead, so they are never cut to the description's
      // length or mistaken for a topic.
      const sLyr = h('textarea', { class: 'input', rows: 5, maxlength: MAX_LYRICS, placeholder: '[Verse]\nYour lines here…\n\n[Chorus]\nThe hook…', 'aria-label': 'Your lyrics (optional)', value: form.lyrics });
      const sLc = h('div', { class: 'counter' }, `${form.lyrics.length}/${MAX_LYRICS}`);
      const setLyrics = (text) => { form.lyrics = String(text).slice(0, MAX_LYRICS); sLyr.value = form.lyrics; sLc.textContent = `${form.lyrics.length}/${MAX_LYRICS}`; };
      sLyr.addEventListener('input', () => setLyrics(sLyr.value));
      ta.addEventListener('paste', (e) => {
        const text = e.clipboardData && e.clipboardData.getData('text/plain');
        if (!text || form.instrumental || !looksLikeLyrics(text)) return;
        e.preventDefault();
        setLyrics(form.lyrics.trim() ? `${form.lyrics.trim()}\n\n${text.trim()}` : text.trim());
        toast('Those look like lyrics, so they went in the lyrics box and will be sung as written.');
        sLyr.focus();
      });
      lyricsWrap = h('div', { hidden: form.instrumental },
        h('label', { class: 'field' }, h('span', {}, 'Your lyrics (optional)'), sLyr), sLc,
        h('div', { class: 'hint' }, 'Leave empty and lyrics are written for you from the description.'));
      mount(panelBody,
        h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Describe your song'), ta), counter),
        h('div', {}, h('div', { class: 'small muted', style: { marginBottom: '8px' } }, 'Ideas'), h('div', { class: 'chips' },
          IDEAS.slice(0, 6).map((idea) => chip(idea.split(',')[0], false, () => { ta.value = form.prompt = idea; counter.textContent = `${idea.length}/${MAX_PROMPT}`; ta.focus(); })))),
        instSwitch, lyricsWrap, voiceWrap,
        field('Engine', engineSeg), engineNote, aiRow);
    } else {
      const titleIn = h('input', { class: 'input', maxlength: 120, placeholder: 'Leave empty for an automatic title', value: form.title, onInput: (e) => { form.title = e.target.value; } });
      const genreChips = h('div', { class: 'chips' });
      const drawGenres = () => mount(genreChips, Object.entries(GENRES).map(([k, g]) => chip(g.name, form.genre === k, () => { form.genre = k; drawGenres(); }, g.color)));
      drawGenres();
      const moodChips = h('div', { class: 'chips' });
      const drawMoods = () => mount(moodChips, Object.entries(MOODS).map(([k, m]) => chip(m.name, form.mood === k, () => { form.mood = k; drawMoods(); })));
      drawMoods();
      const styleIn = h('input', { class: 'input', maxlength: 300, placeholder: 'Extra style words, e.g. bansuri, warm, 90s', value: form.style, onInput: (e) => { form.style = e.target.value; } });
      const lyricsTa = h('textarea', { class: 'input', rows: 10, maxlength: MAX_LYRICS, placeholder: '[Verse]\nYour lines here…\n\n[Chorus]\nThe hook…', 'aria-label': 'Lyrics', value: form.lyrics });
      const lc = h('div', { class: 'counter' }, `${form.lyrics.length}/${MAX_LYRICS}`);
      lyricsTa.addEventListener('input', () => { form.lyrics = lyricsTa.value.slice(0, MAX_LYRICS); lc.textContent = `${form.lyrics.length}/${MAX_LYRICS}`; });
      const writeBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => {
        const topic = form.title || form.style || GENRES[form.genre].name;
        const w = writeLyrics({ topic: topic.toLowerCase(), mood: form.mood, seed: randomSeed() });
        lyricsTa.value = form.lyrics = w.text;
        lc.textContent = `${w.text.length}/${MAX_LYRICS}`;
        if (!form.title) { titleIn.value = form.title = w.title; }
      } }, icon('pen'), 'Write lyrics for me');
      lyricsWrap = h('div', { hidden: form.instrumental },
        h('div', { class: 'row spread', style: { marginBottom: '6px' } }, h('span', { style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5' } }, 'Lyrics'), writeBtn),
        lyricsTa, lc,
        h('div', { class: 'hint' }, 'Use [Verse], [Chorus], [Bridge] tags. Leave empty and lyrics are written for you. Hindi and Nepali (Devanagari) work too.'));

      const bpmOut = h('span', {}, form.bpm ? `${form.bpm} BPM` : 'Auto');
      const bpmIn = h('input', { type: 'range', min: '0', max: '180', step: '1', value: String(form.bpm || 0), 'aria-label': 'Tempo', onInput: (e) => { let v = +e.target.value; if (v && v < 56) v = 56; form.bpm = v; bpmOut.textContent = v ? `${v} BPM` : 'Auto'; } });
      const keySel = h('select', { class: 'input', onChange: (e) => { form.key = +e.target.value; } },
        h('option', { value: '-1' }, 'Auto'), NOTE_NAMES.map((n, i) => h('option', { value: String(i) }, n)));
      keySel.value = String(form.key);
      const scaleSel = h('select', { class: 'input', onChange: (e) => { form.scale = e.target.value; } },
        h('option', { value: '' }, 'Auto'), Object.keys(SCALES).map((s) => h('option', { value: s }, s.replace(/([A-Z])/g, ' $1').toLowerCase())));
      scaleSel.value = form.scale;
      const seedIn = h('input', { class: 'input', inputmode: 'numeric', maxlength: 10, placeholder: 'Random', value: form.seed, onInput: (e) => { form.seed = e.target.value.replace(/\D/g, ''); e.target.value = form.seed; } });

      mount(panelBody,
        field('Title', titleIn),
        h('div', {}, h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, 'Genre'), genreChips),
        h('div', {}, h('div', { style: { fontWeight: 600, fontSize: '13px', color: '#c7d2f5', marginBottom: '8px' } }, 'Mood'), moodChips),
        field('Style notes', styleIn),
        instSwitch, voiceWrap, lyricsWrap,
        h('details', { class: 'more' }, h('summary', {}, 'More options'),
          h('div', { class: 'stack' },
            h('label', { class: 'field' }, h('span', {}, 'Tempo ', bpmOut), bpmIn),
            h('div', { class: 'opt-row' }, field('Key', keySel), field('Scale', scaleSel)),
            field('Seed', seedIn, 'Same settings + same seed = the same song.'))),
        field('Engine', engineSeg), engineNote, aiRow);
    }
    drawAi();
  }

  function loadFrom(spec) {
    Object.assign(form, {
      mode: 'custom', title: spec.title || '', genre: GENRES[spec.genre] ? spec.genre : 'pop', mood: MOODS[spec.mood] ? spec.mood : 'happy',
      style: spec.style || '', lyrics: spec.lyrics || '', instrumental: !!spec.instrumental, voice: spec.voice === 'male' ? 'male' : 'female',
      bpm: spec.bpm || 0, key: spec.key ?? -1, scale: spec.scale || '', seed: spec.seed != null ? String(spec.seed) : '', engine: spec.engine || form.engine,
    });
  }

  function buildSpecs() {
    const n = settings.versions;
    const seed0 = form.seed ? (parseInt(form.seed, 10) >>> 0) : randomSeed();
    let spec;
    if (form.mode === 'simple') {
      let text = form.prompt.trim();
      let lyrics = form.lyrics.trim();
      // Lyrics typed straight into the description are sung, not used as a topic.
      if (!lyrics && looksLikeLyrics(text)) { lyrics = text; text = ''; }
      if (!text && !lyrics) throw new Error('Describe your song first, or pick an idea.');
      const p = parsePrompt(text || lyrics.split('\n').slice(0, 4).join(' '));
      const instrumental = form.instrumental || !!p.instrumental;
      if (!instrumental && lyrics && !parseLyrics(lyrics).some((x) => x.lines.length)) throw new Error('The lyrics have no lines to sing.');
      spec = { ...p, style: (text || '').slice(0, 300) || undefined, engine: form.engine, instrumental, voice: p.voice || form.voice };
      if (!instrumental && lyrics) spec.lyrics = lyrics;
      if (!spec.mood) delete spec.mood;
      if (!spec.genre) delete spec.genre;
    } else {
      if (!form.instrumental && form.lyrics.trim()) {
        const parsed = parseLyrics(form.lyrics);
        if (!parsed.some((s) => s.lines.length)) throw new Error('The lyrics have no lines to sing.');
      }
      const p = parsePrompt(form.style || '');
      spec = {
        title: form.title.trim() || undefined, genre: form.genre, mood: form.mood, style: form.style.trim() || undefined,
        lyrics: form.instrumental ? '' : form.lyrics.trim(), instrumental: form.instrumental, voice: form.voice, engine: form.engine,
        bpm: form.bpm || undefined, key: form.key >= 0 ? form.key : undefined, scale: form.scale || undefined,
        topic: (form.title || p.topic || '').toLowerCase().slice(0, 60), instruments: p.instruments,
      };
    }
    // My voice: the song remembers which recording it is matched to, and the
    // built-in singer's base voice follows that recording.
    if (!spec.instrumental && singingMine()) { spec.voiceProfile = profile.id; spec.voice = profile.analysis.base === 'male' ? 'male' : 'female'; }
    const out = [];
    for (let i = 0; i < n; i++) out.push({ ...spec, seed: (seed0 + i * 7919) >>> 0 });
    // Version 2 keeps the same title and lyrics so the two are comparable.
    return out;
  }

  let busy = false;
  async function create() {
    if (busy) return;
    let specs;
    try { specs = buildSpecs(); } catch (e) { toast(e.message, 'error'); return; }
    busy = true; setBtn(true);
    try {
      if (form.useAi && settings.aiEnabled) {
        const ok = await createWithAi(specs[0]);
        if (ok) return;
      }
      const made = [];
      let first = makeSong(specs[0]);
      made.push(first);
      for (let i = 1; i < specs.length; i++) {
        // Same lyrics, but at this version's tempo a length-fitted song may
        // sing fewer lines: keep the ones it sings.
        made.push(makeSong({ ...specs[i], title: first.spec.title, lyrics: first.spec.lyrics }, { label: `v${i + 1}` }, { fitLyrics: true }));
      }
      if (made.length > 1) first.label = 'v1';
      for (const s of made.slice().reverse()) addSong(s, true);
      for (const s of made) {
        await saveSong(s).catch((e) => toast(e.message, 'error'));
      }
      let autoplayed = false;
      for (const s of made) {
        const row = rows.get(s.id);
        row && row.setProgress(0.01);
        try {
          const r = await renderSong(s, { signal: left.signal, onProgress: (v) => row && row.setProgress(v) });
          row && row.setProgress(1);
          if (r.score?.capped && s === made[0]) toast(`Songs can be up to ${MAX_SONG_SECONDS / 60} minutes long, so the end of these lyrics was left out.`, '', 8000);
          // The song may have been deleted while it rendered: don't bring it back.
          if (wasDeleted(s)) continue;
          await saveSong(s).catch(() => {});
          if (!autoplayed && !player.state().playing) { autoplayed = true; player.setQueue(songs); player.play(s); }
        } catch (e) {
          if (isAbortError(e)) break;
          row && row.setProgress(1);
          toast('Could not make this song: ' + (e.message || e), 'error', 8000);
        }
      }
      const lead = made[0];
      if (lead.spec.voiceProfile && cloneReady && getSettings().voiceClone && getSettings().aiEnabled && !wasDeleted(lead) && !left.signal.aborted) await cloneFirst(lead);
    } finally {
      busy = false; setBtn(false);
    }
  }

  // Real clone on the user's own server; the song keeps the matched voice
  // if anything goes wrong.
  async function cloneFirst(s) {
    const t = toast('Cloning the vocals on your local AI server…', '', 3600000);
    try {
      await cloneSongVocals(s, { signal: left.signal, onProgress: (v) => { t.textContent = `Cloning the vocals on your local AI server… ${Math.round(v * 100)}%`; } });
      t.remove();
      if (wasDeleted(s)) return;
      await saveSong(s);
      player.invalidate(s.id);
      toast('The vocals are now in your own voice (cloned on your server).', 'ok', 6000);
    } catch (e) {
      t.remove();
      if (isAbortError(e)) return;
      toast(`Cloning didn’t work (${String(e.message || e).replace(/[.\s]+$/, '')}), so the song keeps the matched voice.`, 'error', 9000);
    }
  }

  async function createWithAi(spec) {
    const ai = new LocalAI(settings.aiUrl, settings.aiToken);
    const t = toast('Checking your local AI server…', '', 600000);
    try {
      const health = await ai.health();
      if (!health.capabilities?.song) throw new Error('the song model is not installed on the server');
      const titleText = spec.title || (spec.topic ? titleCase(spec.topic) : 'AI Song');
      let lyrics = spec.lyrics || '';
      if (!spec.instrumental && !lyrics) lyrics = writeLyrics({ topic: spec.topic || '', mood: spec.mood || 'happy', seed: spec.seed }).text;
      const style = [GENRES[spec.genre]?.name, MOODS[spec.mood]?.name, spec.style, spec.voice && !spec.instrumental ? `${spec.voice} vocals` : '', spec.bpm ? `${spec.bpm} bpm` : ''].filter(Boolean).join(', ');
      t.textContent = 'Your local AI server is composing… this can take a few minutes.';
      const blob = await ai.song({ prompt: style.slice(0, 1000), lyrics: lyrics.slice(0, 6000), instrumental: !!spec.instrumental, duration: spec.duration || 90, seed: spec.seed }, {
        onProgress: (p, status) => { t.textContent = `Local AI: ${status} ${Math.round((p || 0) * 100)}%`; },
      });
      const song = { id: newId(), kind: 'song', source: 'ai', audio: blob, createdAt: Date.now(), favorite: false,
        spec: { title: titleText, lyrics, instrumental: !!spec.instrumental, style, genre: spec.genre || 'pop', mood: spec.mood, voice: spec.voice, seed: spec.seed } };
      await saveSong(song);
      addSong(song, true);
      t.remove();
      player.setQueue(songs); player.play(song);
      return true;
    } catch (e) {
      t.remove();
      toast(`Local AI server: ${String(e.message || e).replace(/[.?!\s]+$/, '')}. Using the built-in engine instead.`, 'error', 8000);
      return false;
    }
  }

  function addSong(s, top) {
    if (rows.has(s.id)) return;
    const row = songRow(s, { list: () => songs, onRemove: (x) => { rows.get(x.id)?.remove(); rows.delete(x.id); songs = songs.filter((y) => y.id !== x.id); if (!songs.length) showEmpty(); } });
    rows.set(s.id, row);
    if (top) { songs.unshift(s); list.prepend(row); } else { songs.push(s); list.append(row); }
    empty.remove();
  }
  const empty = h('div', { class: 'empty' }, h('h3', {}, 'Your songs will appear here'), h('p', {}, 'Describe a song on the left and press Create. Everything is made on your device, for free.'));
  const showEmpty = () => list.append(empty);

  setNewSongHandler(async (s) => {
    addSong(s, true);
    const row = rows.get(s.id);
    try {
      await renderSong(s, { signal: left.signal, onProgress: (v) => row && row.setProgress(v) }); row && row.setProgress(1);
      if (wasDeleted(s)) return; // deleted while it rendered
      saveSong(s).catch(() => {}); player.play(s);
    }
    catch (e) { if (isAbortError(e)) return; row && row.setProgress(1); toast(e.message || String(e), 'error'); }
  });

  drawPanel();
  loadProfile();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, 'Studio'), h('h1', {}, 'Create a ', h('span', { class: 'em' }, 'song')), h('p', { class: 'muted' }, 'Full songs with vocals or instrumentals, made in your browser.'))),
    h('div', { class: 'studio' },
      h('section', { class: 'panel', 'aria-label': 'Song settings' }, h('div', { class: 'stack' }, h('div', { class: 'row spread' }, h('h2', {}, 'New song'), modeSeg), panelBody, createBtn)),
      h('section', { 'aria-label': 'Your songs' },
        h('div', { class: 'results-head' }, h('h3', {}, 'Your songs'), h('a', { href: '#/library', class: 'small' }, 'Open library →')),
        list)));

  listSongs().then((all) => {
    for (const s of all.slice(0, 30)) addSong(s, false);
    if (!songs.length) showEmpty();
  }).catch(() => showEmpty());

  // A song deleted elsewhere (its dialog, the Library page) leaves this list too.
  const unsubLibrary = onLibraryChange(() => {
    const gone = songs.filter((s) => wasDeleted(s));
    if (!gone.length) return;
    for (const s of gone) { rows.get(s.id)?.remove(); rows.delete(s.id); }
    songs = songs.filter((s) => !wasDeleted(s));
    if (!songs.length) showEmpty();
  });

  return () => { alive = false; left.abort(); offVoice(); setNewSongHandler(undefined); unsubLibrary(); };
}
