// Voice studio: record your own voice once, and songs can be sung "in my
// voice". In the browser that means voice MATCHING: the melody moves into
// your range and the built-in singer is tuned toward your voice. A real
// clone needs the optional local AI server with Seed-VC (see server/).
//
// Consent rule: only the user's own voice, recorded live from the
// microphone after they tick the consent box. There is no file upload.

import { h, icon, mount, toast, confirmDialog } from '../ui/dom.js';
import { startMic, micSupported } from '../audio/mic.js';
import { analyseTake, describeProfile, isBlocking, MAX_SECONDS, GOOD_SECONDS } from '../audio/voice-analysis.js';
import { getVoiceProfile, saveVoiceProfile, deleteVoiceProfile, onVoiceChange, newVoiceId } from '../store/voice.js';
import { listSongs, saveSong } from '../store/library.js';
import { getSettings, setSettings } from '../store/settings.js';

export const title = 'Voice studio';

export function consentSentence(date = new Date()) {
  const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return `I am recording my own voice for ZECOMPOSER on ${day}, and I won't use it to imitate anyone else.`;
}

const SCRIPT = [
  ['Read aloud', null], // the consent sentence goes here
  ['Say', 'The quick brown fox jumps over the lazy dog.'],
  ['Sing', 'A long “ah” on a low note that feels easy, for about three seconds.'],
  ['Sing', 'A long “ah” on a high note that still feels easy, for about three seconds.'],
  ['Sing', '“La la la la la”, sliding from low to high and back down.'],
];

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function render(root) {
  let alive = true;
  let rec = null; // the running recorder
  let take = null; // { samples, sampleRate, analysis }
  let takeUrl = null, profileUrl = null;
  const sentence = consentSentence();

  // ---------- profile card ----------
  const profileBody = h('div', { class: 'stack' });
  const profileCard = h('section', { class: 'card', 'aria-labelledby': 'vs-prof-h' },
    h('div', { class: 'set-card-head' }, h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon('heart')),
      h('div', {}, h('h2', { id: 'vs-prof-h' }, 'Your voice profile'), h('p', { class: 'muted small' }, 'Kept only in this browser.'))),
    h('div', { class: 'set-body' }, profileBody));

  async function drawProfile() {
    const p = await getVoiceProfile();
    if (!alive) return;
    if (profileUrl) { URL.revokeObjectURL(profileUrl); profileUrl = null; }
    if (!p) {
      mount(profileBody, h('p', { class: 'muted small', id: 'vs-no-profile' }, 'No voice saved yet. Record a take on this page and save it, and Create shows a “Sing in: My voice” option.'));
      return;
    }
    profileUrl = URL.createObjectURL(p.take);
    const when = new Date(p.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    mount(profileBody,
      h('ul', { class: 'vs-facts', id: 'vs-profile-facts' }, describeProfile(p.analysis).map((t) => h('li', {}, t))),
      h('p', { class: 'small muted' }, `Recorded ${when}, ${Math.round(p.analysis.duration)} seconds. Your consent: “${p.consent.sentence}”`),
      h('div', {}, h('span', { class: 'set-label', id: 'vs-prof-play' }, 'Your take'), h('audio', { controls: true, src: profileUrl, preload: 'none', 'aria-labelledby': 'vs-prof-play', class: 'vs-audio' })),
      h('div', { class: 'row' },
        h('a', { class: 'btn btn-dark btn-sm', href: '#/create' }, icon('music'), 'Make a song in my voice'),
        h('button', { class: 'btn btn-ghost btn-sm vs-delete', type: 'button', onClick: removeVoice }, icon('trash'), 'Delete my voice')),
      h('p', { class: 'hint' }, 'Delete removes the take, the measurements and any cloned vocals from this browser. Songs made with it then use the built-in voice.'));
  }

  async function removeVoice() {
    const ok = await confirmDialog('Delete your voice from this browser? Songs sung in it go back to the built-in voice.', { ok: 'Delete my voice', danger: true });
    if (!ok || !alive) return;
    try {
      await deleteVoiceProfile();
      // Cloned vocals are made from your voice too: they go as well.
      for (const s of await listSongs()) {
        if (!s.cloneVocals && !s.cloneOf) continue;
        const { cloneVocals, cloneOf, ...rest } = s;
        await saveSong(rest).catch(() => {});
      }
      setSettings({ singIn: 'builtin', voiceClone: false });
      toast('Your voice was deleted from this browser.', 'ok');
    } catch (e) {
      toast('Could not delete your voice: ' + (e.message || e), 'error', 8000);
    }
    drawProfile();
  }

  // ---------- recorder ----------
  const status = h('p', { class: 'vs-status', role: 'status', 'aria-live': 'polite' });
  const consentBox = h('input', { type: 'checkbox', id: 'vs-consent', onChange: () => updateButtons() });
  const consentLabel = h('label', { class: 'vs-consent', for: 'vs-consent' }, consentBox,
    h('span', {}, 'This is my own voice. I’m recording myself, and I won’t use this to imitate anyone else.'));
  const recordBtn = h('button', { class: 'btn btn-accent', type: 'button', id: 'vs-record', 'aria-describedby': 'vs-record-hint', onClick: () => start() }, icon('mic'), 'Start recording');
  const stopBtn = h('button', { class: 'btn btn-dark', type: 'button', id: 'vs-stop', hidden: true, onClick: () => stop() }, icon('stop'), 'Stop');
  const recordHint = h('div', { class: 'hint', id: 'vs-record-hint' });
  const timer = h('span', { class: 'vs-timer', 'aria-hidden': 'true' }, `0:00 / ${fmt(MAX_SECONDS)}`);
  const meterFill = h('i');
  const meter = h('div', { class: 'bar vs-meter', role: 'meter', 'aria-label': 'Microphone level', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', hidden: true }, meterFill);
  const review = h('div', { class: 'stack', id: 'vs-review' });
  const sup = micSupported();

  function updateButtons() {
    const recording = !!rec;
    recordBtn.hidden = recording;
    stopBtn.hidden = !recording;
    meter.hidden = !recording;
    const can = sup.ok && consentBox.checked && !recording;
    recordBtn.disabled = !can;
    consentBox.disabled = recording;
    recordHint.textContent = !sup.ok
      ? (sup.why === 'insecure' ? 'Recording needs a secure page: open the studio over https or on localhost.' : 'This browser can’t record here. Try a recent Chrome, Edge, Firefox or Safari.')
      : !consentBox.checked ? 'Tick the box above to start. Only record your own voice.'
        : `Read the script, then sing. Aim for 15 to 30 seconds; it stops by itself at ${MAX_SECONDS}.`;
  }

  async function start() {
    // The button is disabled without consent; this guards keyboard and
    // scripted clicks too.
    if (rec || !consentBox.checked || !sup.ok) return;
    discardTake();
    status.textContent = 'Asking for the microphone…';
    recordBtn.disabled = true;
    try {
      const r = await startMic({
        maxSeconds: MAX_SECONDS,
        onLevel: (p) => { const v = Math.min(100, Math.round(Math.sqrt(p) * 100)); meterFill.style.width = v + '%'; meter.setAttribute('aria-valuenow', String(v)); meter.classList.toggle('hot', p > 0.97); },
        onTick: (sec) => { timer.textContent = `${fmt(sec)} / ${fmt(MAX_SECONDS)}`; },
        onAutoStop: (why) => { if (rec) { status.textContent = why === 'ended' ? 'The microphone stopped.' : `Stopped at ${MAX_SECONDS} seconds.`; stop(); } },
      });
      if (!alive) { r.cancel(); return; }
      rec = r;
      status.textContent = 'Recording. Read the script out loud, then sing the notes.';
      updateButtons();
      stopBtn.focus();
    } catch (e) {
      rec = null;
      status.textContent = e.message || String(e);
      updateButtons();
    }
  }

  async function stop() {
    const r = rec;
    if (!r) return;
    rec = null;
    const out = await r.stop();
    if (!alive) return;
    updateButtons();
    status.textContent = 'Checking your take…';
    // Let the status paint before the analysis (a second or so).
    await new Promise((res) => setTimeout(res, 30));
    let analysis;
    try { analysis = analyseTake(out.samples, out.sampleRate); }
    catch (e) { status.textContent = 'Could not check this take: ' + (e.message || e); return; }
    if (!alive) return;
    take = { ...out, analysis };
    drawReview();
  }

  function discardTake() {
    take = null;
    if (takeUrl) { URL.revokeObjectURL(takeUrl); takeUrl = null; }
    review.replaceChildren();
  }

  async function drawReview() {
    const a = take.analysis;
    const blocked = isBlocking(a);
    const { encodeWav } = await import('../export/wav.js');
    if (!alive || !take) return;
    take.wav = new Blob([encodeWav([take.samples], take.sampleRate)], { type: 'audio/wav' });
    takeUrl = URL.createObjectURL(take.wav);
    const head = h('h3', { tabindex: '-1', id: 'vs-review-h' }, blocked ? 'This take can’t be used' : 'Your take');
    const saveBtn = h('button', { class: 'btn btn-accent', type: 'button', id: 'vs-save', disabled: blocked, onClick: () => save(saveBtn) }, icon('check'), 'Save my voice');
    mount(review,
      head,
      a.issues.length ? h('ul', { class: 'vs-issues' }, a.issues.map((i) => h('li', { class: i.level }, h('b', {}, i.level === 'block' ? 'Problem: ' : 'Note: '), i.text))) : null,
      blocked ? null : h('ul', { class: 'vs-facts' }, describeProfile(a).map((t) => h('li', {}, t))),
      h('div', {}, h('span', { class: 'set-label', id: 'vs-take-play' }, 'Listen back'), h('audio', { controls: true, src: takeUrl, 'aria-labelledby': 'vs-take-play', class: 'vs-audio' })),
      h('div', { class: 'row' }, saveBtn,
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { discardTake(); status.textContent = 'Take discarded.'; recordBtn.focus(); } }, 'Discard'),
        h('button', { class: 'btn btn-ghost', type: 'button', disabled: !consentBox.checked, onClick: () => start() }, 'Record again')));
    status.textContent = blocked ? 'This take can’t be used. See the problem below.' : `Take checked: ${Math.round(a.duration)} seconds.${a.duration < GOOD_SECONDS ? ' A longer take reads your range better.' : ''}`;
    head.focus();
  }

  async function save(btn) {
    if (!take || isBlocking(take.analysis) || !consentBox.checked) return;
    btn.disabled = true;
    const prev = await getVoiceProfile();
    if (prev && !(await confirmDialog('Replace the voice you saved before? Songs sung in the old one go back to the built-in voice.', { ok: 'Replace my voice' }))) { btn.disabled = false; return; }
    try {
      await saveVoiceProfile({
        id: newVoiceId(), createdAt: Date.now(),
        consent: { own: true, sentence, date: new Date().toISOString().slice(0, 10) },
        take: take.wav, sampleRate: take.sampleRate, analysis: take.analysis,
      });
      if (getSettings().singIn !== 'mine') setSettings({ singIn: 'mine' });
      discardTake();
      consentBox.checked = false;
      updateButtons();
      status.textContent = 'Your voice is saved. Create now sings in it.';
      toast('Your voice is saved in this browser.', 'ok');
      await drawProfile();
      profileCard.querySelector('h2')?.setAttribute('tabindex', '-1');
      profileCard.querySelector('h2')?.focus();
    } catch (e) {
      btn.disabled = false;
      toast(e.message || String(e), 'error', 8000);
    }
  }

  // ---------- page ----------
  const script = h('ol', { class: 'vs-script', 'aria-label': 'What to say and sing' },
    SCRIPT.map(([verb, text]) => h('li', {}, h('b', {}, verb + ': '), text || h('q', { class: 'vs-sentence' }, sentence))));

  const recordCard = h('section', { class: 'card', 'aria-labelledby': 'vs-rec-h' },
    h('div', { class: 'set-card-head' }, h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon('mic')),
      h('div', {}, h('h2', { id: 'vs-rec-h' }, 'Record your voice'), h('p', { class: 'muted small' }, 'From your microphone only. There is no upload, so nobody else’s recording can be used.'))),
    h('div', { class: 'set-body stack' },
      consentLabel,
      h('div', {}, h('span', { class: 'set-label' }, 'The script (about 20 seconds)'), script,
        h('p', { class: 'hint' }, 'The first line is your spoken consent, saved with the take. ZECOMPOSER can’t check the words; it keeps them as your record.')),
      h('div', { class: 'row vs-controls' }, recordBtn, stopBtn, timer),
      meter, recordHint, status, review));

  const aboutCard = h('section', { class: 'card', 'aria-labelledby': 'vs-how-h' },
    h('div', { class: 'set-card-head' }, h('span', { class: 'set-ico', 'aria-hidden': 'true' }, icon('help')),
      h('div', {}, h('h2', { id: 'vs-how-h' }, 'Matching and cloning'), h('p', { class: 'muted small' }, 'What happens to your voice.'))),
    h('div', { class: 'set-body stack small' },
      h('p', {}, h('b', {}, 'In your browser: voice matching. '), 'Your recording is measured on this device: your pitch range, the middle of your voice and roughly where your vowel resonances sit. Songs sung in “My voice” move the melody into your range and tune the built-in singer toward your voice. It still sounds like the built-in singer, not like you.'),
      h('p', {}, h('b', {}, 'Real cloning: your own AI server. '), 'With the optional local AI server and Seed-VC installed on your computer (a graphics card is strongly recommended), Create can send the song’s vocals and your take to that server, which sings them in your voice. Seed-VC is a separate install under its own licence (GPL-3.0). ', h('a', { href: '#/help/ai' }, 'Setup guide'), '.'),
      h('p', {}, h('b', {}, 'Your voice stays yours. '), 'The take is kept in this browser only. Nothing is uploaded, except to your own local AI server and only when you turn on cloning. Only record your own voice.')));

  updateButtons();
  mount(root,
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow' }, 'Studio'),
      h('h1', {}, 'Voice ', h('span', { class: 'em' }, 'studio')),
      h('p', { class: 'muted' }, 'Record your own voice once, then make songs sung in your range and tone.'))),
    h('div', { class: 'vs-grid' }, recordCard, h('div', { class: 'vs-col' }, profileCard, aboutCard)));
  drawProfile();
  const off = onVoiceChange(() => { if (alive) drawProfile(); });

  return () => {
    alive = false;
    off();
    if (rec) { rec.cancel(); rec = null; }
    discardTake();
    if (profileUrl) URL.revokeObjectURL(profileUrl);
  };
}
