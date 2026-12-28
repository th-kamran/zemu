// Voice studio end to end in headless Chrome with a fake microphone.
// Usage: node test/voice-studio.mjs   (needs: npm i -D puppeteer)
// Chrome's fake capture device plays a WAV made here (a sung glide), so the
// analysis is the same every run. Checks: recording is blocked until the
// consent box is ticked (mouse and keyboard), a take records, is analysed
// and saved, Create offers "Sing in: My voice" and a song made with it
// renders and plays, a "real clone" through a stand-in local AI server
// replaces the vocals, the certificate says so, Delete removes the voice and
// the cloned vocals and the song falls back to the built-in voice with a
// note, a denied or missing microphone gives a clear message, the page fits
// a phone, and there are no console errors.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url));
const { encodeWav } = await import(pathToFileURL(join(root, 'js/export/wav.js')).href);
const work = join(tmpdir(), 'zc-voice-test');
await rm(work, { recursive: true, force: true });
await mkdir(join(work, 'dl'), { recursive: true });

// A "singer": a buzzy tone gliding G2 (98 Hz) to G3 (196 Hz) and back, with
// a short breath every 3 s, 30 s long (Chrome loops the file).
function sungGlide(sr = 48000, seconds = 30) {
  const x = new Float32Array(sr * seconds);
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr;
    const f = 98 * Math.pow(2, 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 6));
    ph += (2 * Math.PI * f) / sr;
    const gap = (t % 3) > 2.8 ? 0 : 1;
    let v = 0;
    for (let k = 1; k <= 6; k++) v += Math.sin(k * ph) / k;
    x[i] = 0.3 * v * gap;
  }
  return x;
}
const micWav = join(work, 'mic.wav');
await writeFile(micWav, Buffer.from(encodeWav([sungGlide()], 48000)));

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const server = createServer(async (req, res) => {
  try {
    const p = normalize(join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html')));
    if (!p.startsWith(root)) throw new Error('bad path');
    const body = await readFile(p);
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// A stand-in local AI server that answers like server/app.py with voice
// conversion, and returns a plain tone as the "converted" vocals.
const ai = { uploads: [], healthCalls: 0 };
const JOB = 'a'.repeat(32);
const converted = Buffer.from(encodeWav([Float32Array.from({ length: 44100 * 40 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / 44100))], 44100));
const aiServer = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': base, 'access-control-allow-headers': 'Content-Type, X-Zecomposer-Token', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const json = (o, code = 200) => { res.writeHead(code, { ...cors, 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/api/health') { ai.healthCalls++; return json({ ok: true, version: 'test', capabilities: { song: false, extend: false, separate: false, lyrics: false, sfx: false, voice: true }, models: { 'seed-vc': 'ready' } }); }
  if (req.url === '/api/voice/convert' && req.method === 'POST') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { ai.uploads.push(Buffer.concat(chunks).toString('latin1')); json({ job_id: JOB }, 202); });
    return;
  }
  if (req.url === `/api/jobs/${JOB}`) return json({ status: 'done', progress: 1, error: null, kind: 'voice' });
  if (req.url === `/api/jobs/${JOB}/result`) { res.writeHead(200, { ...cors, 'content-type': 'audio/wav' }); res.end(converted); return; }
  json({ error: 'not found' }, 404);
});
await new Promise((r) => aiServer.listen(0, '127.0.0.1', r));
const aiUrl = `http://127.0.0.1:${aiServer.address().port}`;

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micWav}`] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const cdp = await page.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(work, 'dl') });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (sel) => page.$eval(sel, (e) => e.textContent).catch(() => '');
async function clickText(sel, t) {
  const ok = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(t) && e.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, t);
  if (!ok) throw new Error(`no ${sel} with "${t}"`);
}

try {
  await page.goto(base + '/index.html#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, mp3kbps: 128 })));
  await page.goto(base + '/index.html#/voice');
  await page.waitForSelector('#vs-record');
  check(await page.$eval('.nav-links a[href="#/voice"]', (a) => a.textContent === 'Voice' && a.getAttribute('aria-current') === 'page'), 'Voice is in the nav and current');
  check(await page.$eval('#vs-record', (b) => b.disabled), 'Record is disabled before consent');
  check((await text('#vs-record-hint')).includes('Tick the box'), 'the hint asks for consent first');
  check((await text('.vs-sentence')).includes(new Date().getFullYear().toString()), 'the consent sentence has today’s date');
  // A scripted click on the disabled button records nothing.
  await page.evaluate(() => { const b = document.querySelector('#vs-record'); b.disabled = false; b.click(); b.disabled = true; });
  await sleep(500);
  check(await page.$eval('#vs-stop', (b) => b.hidden) && !(await text('.vs-status')).includes('Recording'), 'no recording without consent, even if the button is forced');
  check(!(await page.$('input[type="file"]')), 'there is no file upload');

  // Keyboard only: tick the box with Space, start with Enter.
  await page.focus('#vs-consent');
  await page.keyboard.press('Space');
  check(await page.$eval('#vs-consent', (c) => c.checked) && !(await page.$eval('#vs-record', (b) => b.disabled)), 'Space ticks the box and enables Record');
  await page.focus('#vs-record');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#vs-stop').hidden, { timeout: 10000 });
  check((await text('.vs-status')).includes('Recording'), 'recording started from the keyboard');
  check(await page.$eval('#vs-consent', (c) => c.disabled), 'the consent box is locked while recording');
  await sleep(9500);
  check(Number(await page.$eval('.vs-meter', (m) => m.getAttribute('aria-valuenow'))) > 0, 'the level meter moves');
  await page.keyboard.press('Enter'); // focus is on Stop
  await page.waitForSelector('#vs-review h3', { timeout: 20000 });
  const reviewHead = await text('#vs-review h3');
  check(reviewHead === 'Your take', 'the take is analysed and usable', reviewHead + ' ' + await text('#vs-review'));
  const facts = await text('#vs-review .vs-facts');
  check(/Your comfortable range: [A-G]#?2 to [A-G]#?3/.test(facts), 'the range is in plain words', facts.slice(0, 120));
  check(/lower \(male\) voice/.test(facts), 'a low voice gets the lower base voice');
  check((await text('.vs-issues')).includes('15 to 30'), 'a 9-second take gets the “longer is better” note');
  check(await page.$eval('#vs-review audio', (a) => a.src.startsWith('blob:')), 'the take can be played back');
  await page.click('#vs-save');
  await page.waitForSelector('#vs-profile-facts', { timeout: 10000 });
  const stored = await page.evaluate(async () => {
    const { getVoiceProfile } = await import('/js/store/voice.js');
    const p = await getVoiceProfile();
    return p && { id: p.id, type: p.take.type, size: p.take.size, own: p.consent.own, sentence: p.consent.sentence, base: p.analysis.base };
  });
  check(stored && stored.type === 'audio/wav' && stored.size > 48000 * 2 * 8 && stored.own && /my own voice/.test(stored.sentence), 'the take is saved in IndexedDB with the consent', JSON.stringify(stored));
  check(!(await page.$eval('#vs-consent', (c) => c.checked)), 'the consent box is cleared for the next take');

  // A second tab sees the same profile.
  const tab2 = await browser.newPage();
  await tab2.goto(base + '/index.html#/voice');
  await tab2.waitForSelector('#vs-profile-facts', { timeout: 10000 });
  check(true, 'a second tab shows the saved voice');
  await page.bringToFront(); // a hidden tab gets throttled timers and no animation frames

  // ---------- server down: My voice still works, no clone offer ----------
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('zecomposer.settings')); localStorage.setItem('zecomposer.settings', JSON.stringify({ ...s, aiEnabled: true, aiUrl: 'http://127.0.0.1:9', voiceClone: true })); });
  await page.goto(base + '/index.html#/');
  await page.reload();
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('[aria-labelledby="create-singin-l"]', { timeout: 10000 });
  await sleep(3500);
  check(!(await page.evaluate(() => [...document.querySelectorAll('.switch')].some((s) => s.textContent.includes('real clone')))), 'with the server down there is no clone offer, and My voice stays');

  // ---------- Create in My voice ----------
  await page.evaluate((u) => { const s = JSON.parse(localStorage.getItem('zecomposer.settings')); localStorage.setItem('zecomposer.settings', JSON.stringify({ ...s, aiEnabled: true, aiUrl: u, voiceClone: true })); }, aiUrl);
  await page.goto(base + '/index.html#/');
  await page.reload();
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('[aria-labelledby="create-singin-l"]', { timeout: 10000 });
  const singIn = await page.$eval('[aria-labelledby="create-singin-l"] [aria-pressed="true"]', (b) => b.textContent);
  check(singIn === 'My voice', 'Create offers Sing in, set to My voice after saving', singIn);
  await page.waitForFunction(() => [...document.querySelectorAll('.switch')].some((s) => s.textContent.includes('real clone')), { timeout: 10000 });
  check(true, 'the real clone option appears when the server reports voice conversion');
  await page.type('textarea', 'a calm pop song about the river, 20 seconds');
  await clickText('button.create-btn', 'Create');
  await page.waitForFunction(() => document.querySelectorAll('.song').length >= 1 && !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 240000 });
  const made = await page.evaluate(async () => {
    const { listSongs } = await import('/js/store/library.js');
    const { cached } = await import('/js/ui/songs.js');
    const player = await import('/js/ui/player.js');
    const s = (await listSongs())[0];
    const st = player.state();
    return { id: s.id, voiceProfile: s.spec.voiceProfile, voice: s.spec.voice, clone: s.cloneVocals?.size || 0, cloneOf: s.cloneOf, match: cached(s.id)?.vocal?.match, playing: st.playing || st.loading, playingId: st.song?.id };
  });
  check(made.voiceProfile === stored.id && made.voice === 'male', 'the song is flagged with the voice profile and its base voice', JSON.stringify(made));
  check(made.playingId === made.id, 'the song plays');
  check(ai.uploads.length === 1 && /name="vocal"/.test(ai.uploads[0]) && /name="reference"/.test(ai.uploads[0]) && /own-voice/.test(ai.uploads[0]), 'the clone sends the vocals and the take to the local server only');
  check(made.clone > 1000 && made.cloneOf === stored.id, 'the cloned vocals are kept with the song');
  const after = await page.evaluate(async (id) => {
    const { getSong } = await import('/js/store/library.js');
    const { renderSong } = await import('/js/ui/songs.js');
    const r = await renderSong(await getSong(id));
    let peak = 0; for (const v of r.mix[0]) peak = Math.max(peak, Math.abs(v));
    return { match: r.vocal.match, peak, len: r.mix[0].length, vocals: !!r.stems.vocals };
  }, made.id);
  check(after.match === 'cloned' && after.vocals && after.peak > 0.05 && after.peak <= 1, 'the song renders with the cloned vocals mixed in', JSON.stringify(after));

  // The certificate says so.
  const pdfText = await page.evaluate(async (id) => {
    const { getSong } = await import('/js/store/library.js');
    const { downloadAs } = await import('/js/ui/songs.js');
    await downloadAs(await getSong(id), 'certificate');
    return true;
  }, made.id);
  let cert = '';
  for (let i = 0; i < 40 && !cert; i++) { const f = (await readdir(join(work, 'dl'))).find((n) => n.endsWith('certificate.pdf')); if (f) cert = (await readFile(join(work, 'dl', f))).toString('latin1'); else await sleep(250); }
  check(pdfText && /\(Cloned with consent/.test(cert) && /with their consent/.test(cert), 'the certificate says the voice is cloned with consent');

  // ---------- Delete my voice ----------
  await page.goto(base + '/index.html#/voice');
  await page.waitForSelector('.vs-delete');
  await page.click('.vs-delete');
  await page.waitForSelector('.modal');
  await clickText('.modal button', 'Delete my voice');
  await page.waitForSelector('#vs-no-profile', { timeout: 10000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('deleted from this browser')), { timeout: 10000 });
  const gone = await page.evaluate(async (id) => {
    const { getVoiceProfile, _resetVoiceCache } = await import('/js/store/voice.js');
    _resetVoiceCache();
    const { getSong } = await import('/js/store/library.js');
    const s = await getSong(id);
    return { profile: await getVoiceProfile(), clone: !!s.cloneVocals, flag: s.spec.voiceProfile };
  }, made.id);
  check(gone.profile === null && !gone.clone && gone.flag === stored.id, 'Delete removes the voice and the cloned vocals; the song keeps its flag', JSON.stringify(gone));
  await tab2.waitForSelector('#vs-no-profile', { timeout: 10000 });
  check(true, 'the second tab sees the voice deleted');
  await tab2.close();
  const fallback = await page.evaluate(async (id) => {
    const { getSong } = await import('/js/store/library.js');
    const { renderSong } = await import('/js/ui/songs.js');
    const r = await renderSong(await getSong(id));
    await new Promise((res) => setTimeout(res, 100));
    return { match: r.vocal.match, toast: [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ') };
  }, made.id);
  check(fallback.match === 'missing' && /deleted or recorded again/.test(fallback.toast), 'a song whose voice was deleted uses the built-in voice, with a note', JSON.stringify(fallback));

  // Create without a profile shows only the link to the Voice studio.
  await page.goto(base + '/index.html#/create');
  await page.waitForFunction(() => [...document.querySelectorAll('a[href="#/voice"]')].some((a) => a.closest('.panel')), { timeout: 10000 });
  check(!(await page.$('[aria-labelledby="create-singin-l"]')), 'without a voice, Create links to the Voice studio instead');

  // ---------- mic denied / missing / stopped early ----------
  for (const [name, re] of [['NotAllowedError', /blocked/], ['NotFoundError', /No microphone/], ['NotReadableError', /in use/]]) {
    const p = await browser.newPage();
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await p.evaluateOnNewDocument((n) => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('test', n)); }, name);
    await p.goto(base + '/index.html#/voice');
    await p.waitForSelector('#vs-record');
    await p.click('#vs-consent');
    await p.click('#vs-record');
    await p.waitForFunction(() => document.querySelector('.vs-status').textContent.length > 25, { timeout: 5000 }).catch(() => {});
    const msg = await p.$eval('.vs-status', (e) => e.textContent);
    check(re.test(msg) && !(await p.$eval('#vs-record', (b) => b.disabled)), `${name}: a clear message and Record works again`, msg);
    await p.close();
  }
  await page.goto(base + '/index.html#/voice');
  await page.waitForSelector('#vs-record');
  await page.click('#vs-consent');
  await page.click('#vs-record');
  await page.waitForFunction(() => !document.querySelector('#vs-stop').hidden, { timeout: 10000 });
  await sleep(2500);
  await page.click('#vs-stop');
  await page.waitForSelector('#vs-review h3', { timeout: 10000 });
  check((await text('#vs-review h3')).includes('can’t be used') && await page.$eval('#vs-save', (b) => b.disabled), 'a take stopped after 2 s can’t be saved', await text('.vs-issues'));
  // Leaving mid-recording stops the microphone.
  await clickText('#vs-review button', 'Record again');
  await page.waitForFunction(() => !document.querySelector('#vs-stop').hidden, { timeout: 10000 });
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('.studio');
  check(true, 'leaving the page while recording is clean');

  // ---------- phone width ----------
  await page.setViewport({ width: 360, height: 760, isMobile: true, hasTouch: true });
  await page.goto(base + '/index.html#/voice');
  await page.waitForSelector('#vs-record');
  await sleep(500);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(wide <= 0, 'the Voice studio fits a 360 px phone', `${wide}px too wide`);
} catch (e) {
  check(false, 'test run', e.stack || String(e));
}

check(errors.length === 0, 'no console errors', errors.join(' | '));
await browser.close();
server.close();
aiServer.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll voice studio checks passed');
process.exit(failed ? 1 : 0);
