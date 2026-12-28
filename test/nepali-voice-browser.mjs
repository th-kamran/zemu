// Nepali singing (Clear words) in headless Chrome.
// Usage: node test/nepali-voice-browser.mjs   (needs: npm i -D puppeteer; the
// first run downloads two npm packages from the npm registry, see
// test/nepali-fixtures.mjs)
//
// The real runtime is served at its jsDelivr addresses (onnxruntime-web and
// the espeak-ng phonemizer, from their npm packages), and a stand-in Piper
// voice at the Hugging Face addresses (the real 63-77 MB voices can't be
// fetched in tests), so everything but the voice's sound is the real thing:
// the worker, the phonemizer, ONNX inference, the cache.
// 1. Settings: Lyrics language shows with Clear words; choosing Nepali asks
//    first (size and licence), Cancel downloads nothing.
// 2. With the voice blocked, a Devanagari song still renders and plays with
//    the built-in voice, and a toast says why.
// 3. With the stand-in voice: Devanagari and romanized lyrics render with
//    the Nepali voice and play; mixed English and Nepali; Hindi gets a note;
//    the male voice loads the other model; switching the language, two
//    renders at once and cancelling work; the second visit uses the
//    browser's cache. No CSP violations anywhere.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeFiles, fakePiperVoice } from './nepali-fixtures.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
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

let runtime;
try { runtime = await runtimeFiles(); }
catch (e) { console.log(`SKIP: the runtime packages could not be fetched from the npm registry (${e.message})`); server.close(); process.exit(0); }
const HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/ne/ne_NP/';
const female = fakePiperVoice({ speakers: 3, f0: 210 });
const male = fakePiperVoice({ speakers: 1, f0: 120 });
const VOICE_FILES = new Map([
  [HF + 'google/medium/ne_NP-google-medium.onnx', female.onnx],
  [HF + 'google/medium/ne_NP-google-medium.onnx.json', Buffer.from(JSON.stringify(female.config))],
  [HF + 'chitwan/medium/ne_NP-chitwan-medium.onnx', male.onnx],
  [HF + 'chitwan/medium/ne_NP-chitwan-medium.onnx.json', Buffer.from(JSON.stringify(male.config))],
]);
const KOKORO_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/dist/kokoro.web.js';
// A stand-in for the English voice library (as in clear-voice-browser.mjs).
const FAKE_KOKORO = `
export class KokoroTTS {
  static async from_pretrained() { return new KokoroTTS(); }
  async generate(text) {
    const sr = 24000, parts = [new Float32Array(2000)];
    for (const w of String(text).toLowerCase().split(/\\s+/).filter(Boolean)) {
      for (const s of w.match(/[^aeiouy]*[aeiouy]+[^aeiouy]*/g) || [w]) {
        const a = new Float32Array(3000); let ph = 0;
        for (let i = 0; i < a.length; i++) { ph += 180 / sr; a[i] = (ph % 1 < 0.08 ? 0.3 : 0) * Math.min(1, i / 300, (a.length - i) / 300); }
        parts.push(a, new Float32Array(400));
      }
      parts.push(new Float32Array(1200));
    }
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return { audio: out, sampling_rate: sr };
  }
}`;
const typeOf = (u) => (u.endsWith('.wasm') ? 'application/wasm' : /\.m?js$/.test(u) ? 'text/javascript' : u.endsWith('.json') ? 'application/json' : 'application/octet-stream');

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });

// mode: 'block' (nothing from the CDNs), 'no-voice' (the runtime, but the
// voice blocked) or 'fake' (the runtime and the stand-in voice). Each page
// gets its own browser context, so caches don't carry over.
async function openPage(mode) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  const requests = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource|net::/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.evaluateOnNewDocument(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    window.__toasts = [];
    const seen = new WeakSet();
    new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        for (const t of n.matches('.toast') ? [n] : n.querySelectorAll('.toast')) if (!seen.has(t)) { seen.add(t); window.__toasts.push(t.textContent); }
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (/^https:\/\/(cdn\.jsdelivr\.net|huggingface\.co|[^/]*\.hf\.co)\//.test(u)) {
      requests.push(u);
      const cors = { 'access-control-allow-origin': '*' };
      if (mode !== 'block' && runtime.has(u)) { req.respond({ status: 200, contentType: typeOf(u), headers: cors, body: runtime.get(u) }); return; }
      if (mode === 'fake' && VOICE_FILES.has(u)) { req.respond({ status: 200, contentType: typeOf(u), headers: cors, body: VOICE_FILES.get(u) }); return; }
      if (mode === 'fake' && u === KOKORO_URL) { req.respond({ status: 200, contentType: 'text/javascript', headers: cors, body: FAKE_KOKORO }); return; }
      req.abort('blockedbyclient');
      return;
    }
    if (!u.startsWith(base)) { req.abort('blockedbyclient'); return; }
    req.continue();
  });
  return { page, ctx, errors, requests };
}
async function clickText(page, sel, text) {
  const ok = await page.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === text && e.offsetParent !== null)
      || [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text) && e.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} with "${text}"`);
}
const toasts = (page) => page.evaluate(() => window.__toasts.slice());
const pressed = (page, sel) => page.evaluate((sel) => [...document.querySelectorAll(sel)].find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent, sel);

// ---------- 1. Settings: asking first ----------
{
  const { page, ctx, errors, requests } = await openPage('block');
  await page.goto(base + '/index.html#/settings');
  await page.evaluate(() => { localStorage.clear(); localStorage.setItem('zecomposer.settings', JSON.stringify({ vocalStyle: 'clear', clearConsent: true })); });
  await page.reload();
  await page.waitForSelector('.lyrics-lang');
  const row = await page.$eval('.lyrics-lang', (e) => ({ visible: !e.hidden && e.offsetParent !== null, text: e.textContent }));
  check(row.visible && /Lyrics language/.test(row.text) && /Auto/.test(row.text) && /Nepali/.test(row.text), 'Settings shows Lyrics language with Clear words');
  check(await pressed(page, '.lyrics-lang button') === 'Auto', 'Auto is the default');
  check(/Download the Nepali voice \(about \d+ MB\)/.test(row.text), 'a button offers the Nepali download with its size', row.text.slice(0, 160));
  await clickText(page, '.lyrics-lang .seg button', 'Nepali');
  await page.waitForSelector('.modal');
  const ask = await page.$eval('.modal', (m) => m.textContent);
  check(/Nepali voice/.test(ask) && /\d+ MB/.test(ask) && /CC BY-SA 4\.0/.test(ask) && /CC0/.test(ask), 'the size and the licences are shown before downloading', ask.slice(0, 200));
  await clickText(page, '.modal button', 'Cancel');
  await page.waitForFunction(() => !document.querySelector('.modal'));
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('zecomposer.settings')));
  check(await pressed(page, '.lyrics-lang button') === 'Auto' && kept.lyricsLang !== 'ne' && !kept.nepaliConsent, 'Cancel keeps Auto and asks again next time', JSON.stringify(kept));
  check(!requests.some((u) => /huggingface|piper-wasm|onnxruntime/.test(u)), 'nothing of the Nepali voice downloaded before agreeing', requests.join(' '));
  await clickText(page, '.lyrics-lang .seg button', 'Nepali');
  await page.waitForSelector('.modal');
  await clickText(page, '.modal button', 'Download');
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Nepali voice/.test(t.textContent) && /could not load|connection|downloading/i.test(t.textContent)), { timeout: 30000 });
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem('zecomposer.settings')));
  check(s.lyricsLang === 'ne' && s.nepaliConsent === true, 'agreeing saves Nepali', JSON.stringify(s));
  check(requests.some((u) => /onnxruntime-web@1\.20\.1/.test(u)), 'agreeing starts the download');
  check(!(await page.$eval('.lyrics-lang', (e) => /Download the Nepali voice/.test(e.textContent))), 'the download button goes once agreed');
  // The built-in synth hides the language.
  await clickText(page, '.vocal-style .seg button', 'Built-in synth');
  check(await page.$eval('.lyrics-lang', (e) => e.hidden), 'Lyrics language is hidden for the built-in synth');
  check(await page.evaluate(() => window.__csp.length === 0), 'settings: no CSP violations', JSON.stringify(await page.evaluate(() => window.__csp)));
  check(errors.length === 0, 'settings: no console errors', errors.slice(0, 3).join(' | '));
  await ctx.close();
}

// ---------- 2. voice blocked ----------
{
  const { page, ctx, errors } = await openPage('no-voice');
  await page.goto(base + '/index.html#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, vocalStyle: 'clear', clearConsent: true, nepaliConsent: true })));
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('.studio');
  await clickText(page, '.seg button', 'Custom');
  check(await page.$eval('.panel', (p) => /Lyrics language/.test(p.textContent)), 'Create shows Lyrics language');
  await page.type('textarea[aria-label="Lyrics"]', '[Verse]\nम तिमीलाई माया गर्छु\nमेरो देश नेपाल ।\n[Chorus]\nहिमाल पहाड तराई');
  await clickText(page, 'button.create-btn', 'Create');
  await page.waitForFunction(() => document.querySelectorAll('.song').length >= 1, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 240000 });
  await page.waitForFunction(() => document.querySelector('.player .line-now') !== null, { timeout: 30000 });
  await sleep(1500);
  const t1 = await page.$eval('.player .seek span', (e) => e.textContent);
  check(t1 !== '0:00', 'blocked voice: the song renders and plays', t1);
  const ts = (await toasts(page)).join(' | ');
  check(/Nepali voice could not load/.test(ts) && /built-in voice/.test(ts), 'blocked voice: a toast says why', ts.slice(0, 240));
  const r = await page.evaluate(async () => {
    const { cached } = await import('/js/ui/songs.js');
    const { listSongs } = await import('/js/store/library.js');
    const song = (await listSongs())[0];
    const c = cached(song.id);
    let e = 0; const v = c?.stems?.vocals?.[0] || []; for (let i = 0; i < v.length; i += 64) e += v[i] * v[i];
    return { vocal: c?.vocal, vocalsEnergy: e };
  });
  check(r.vocal?.style === 'clear' && r.vocal?.used === 'synth' && r.vocalsEnergy > 1, 'blocked voice: sung by the built-in voice', JSON.stringify(r));
  check(await page.evaluate(() => window.__csp.length === 0), 'blocked voice: no CSP violations', JSON.stringify(await page.evaluate(() => window.__csp)));
  check(errors.length === 0, 'blocked voice: no console errors', errors.slice(0, 3).join(' | '));
  await ctx.close();
}

// ---------- 3. stand-in voice ----------
{
  const { page, ctx, errors, requests } = await openPage('fake');
  await page.goto(base + '/index.html#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, vocalStyle: 'clear', clearConsent: true, nepaliConsent: true, lyricsLang: 'auto' })));
  await page.reload();
  await page.waitForSelector('.hero h1');
  const out = await page.evaluate(async () => {
    const songs = await import('/js/ui/songs.js');
    const { setSettings } = await import('/js/store/settings.js');
    const make = (lyrics, extra = {}) => songs.makeSong({ genre: 'pop', engine: 'lite', seed: 11, duration: 20, lyrics, voice: 'female', ...extra });
    const energy = (r) => { let e = 0; const v = r.stems.vocals[0]; for (let i = 0; i < v.length; i += 64) e += v[i] * v[i]; return e; };
    const res = {};
    const progress = [];
    const t0 = performance.now();
    const a = make('[Verse]\nम तिमीलाई माया गर्छु ।\nमेरो देश नेपाल ॥');
    const r = await songs.renderSong(a, { onProgress: (v) => progress.push(v) });
    res.ms = Math.round(performance.now() - t0);
    res.vocal = r.vocal;
    res.energy = energy(r);
    res.progressRises = progress.length > 5 && progress.every((v, i) => i === 0 || v >= progress[i - 1] - 1e-9) && progress.at(-1) === 1;
    // The same song with the built-in voice sounds different.
    setSettings({ vocalStyle: 'synth' });
    const rs = await songs.renderSong(a);
    let d = 0; const v = r.stems.vocals[0]; for (let i = 0; i < v.length; i += 64) d += Math.abs(v[i] - rs.stems.vocals[0][i]);
    res.differs = d > 1 && rs.vocal.used === 'synth';
    setSettings({ vocalStyle: 'clear' });
    // Romanized Nepali, Lyrics language Nepali.
    setSettings({ lyricsLang: 'ne' });
    const rom = await songs.renderSong(make('[Verse]\nma timilai maya garchhu\ntimro yaad aaunchha', { seed: 12 }));
    res.roman = rom.vocal;
    // Switching to English mid-session: the same Devanagari song is made
    // again, with the built-in voice.
    setSettings({ lyricsLang: 'en' });
    const en = await songs.renderSong(a);
    res.english = en.vocal;
    setSettings({ lyricsLang: 'auto' });
    const back = await songs.renderSong(a);
    res.back = back.vocal;
    // Nepali and English lines in one song: both voices.
    const mixed = await songs.renderSong(make('[Verse]\nम तिमीलाई माया गर्छु\nWalking down the open road\n[Chorus]\nmero desh nepal\nHold on to the light', { seed: 13 }));
    res.mixed = mixed.vocal;
    // The male voice loads its own model.
    const m = await songs.renderSong(make('[Verse]\nहिमाल पहाड तराई', { seed: 14, voice: 'male' }));
    res.male = m.vocal;
    // Hindi: the Nepali voice, with a note.
    const hi = await songs.renderSong(make('[Verse]\nमेरा दिल तेरा है\nतेरे बिना कुछ नहीं', { seed: 15 }));
    res.hindi = hi.vocal;
    // Cancelling, then rendering again.
    const b = make('[Verse]\nसगरमाथा मेरो शान', { seed: 16 });
    const c = new AbortController();
    const p = songs.renderSong(b, { signal: c.signal });
    setTimeout(() => c.abort(), 30);
    try { await p; res.cancel = 'finished'; } catch (err) { res.cancel = err.name; }
    res.afterCancel = (await songs.renderSong(b)).vocal.used;
    // Two renders at once (both versions on the Create page).
    const [x, y] = await Promise.all([songs.renderSong(make('[Verse]\nफूल फुल्यो बारीमा', { seed: 17 })), songs.renderSong(make('[Verse]\nफूल फुल्यो बारीमा', { seed: 18, voice: 'male' }))]);
    res.twoAtOnce = [x.vocal.used, y.vocal.used];
    // A long line, numbers, empty lines and punctuation.
    const long = Array.from({ length: 10 }, () => 'हाम्रो प्यारो नेपाल').join(' ');
    const lr = await songs.renderSong(make(`[Verse]\n${long}\n\n२०८१ साल, जय नेपाल!\n।`, { seed: 19 }));
    res.long = lr.vocal.used;
    // The real phonemizer turned the words into espeak-ng's Nepali phonemes,
    // and the model spoke one stretch of sound per phoneme id.
    const nv = await import('/js/audio/nepali-voice.js');
    const tts = await nv.loadNepaliVoice('female');
    const said = await tts('मेरो देश');
    res.phonemes = said.phonemes;
    res.said = { samples: said.audio.length, rate: said.sampleRate };
    res.toasts = window.__toasts.slice();
    return res;
  });
  // ^ m e ː ɾ o ː (space) d e ː ʃ $ with a pad after each: 2 + 2 * 12 + 1 ids.
  check(/^m.*eː.*ɾ.*oː d.*eː.*ʃ$/.test(out.phonemes || '') && out.said.rate === 22050 && out.said.samples % female.samplesPerId === 0 && out.said.samples >= 20 * female.samplesPerId,
    'the real phonemizer and ONNX runtime ran: espeak-ng phonemes in, audio out', `${out.phonemes} → ${out.said?.samples} samples`);
  check(out.vocal?.used === 'clear' && out.energy > 1, 'stand-in voice: Devanagari lyrics are sung by the Nepali voice', JSON.stringify(out.vocal) + ` in ${out.ms} ms`);
  check(out.progressRises, 'stand-in voice: progress only goes up and ends at 100%');
  check(out.differs, 'stand-in voice: turning it off brings back the built-in voice');
  check(out.roman?.used === 'clear' && out.roman?.lang === 'ne', 'stand-in voice: romanized Nepali is sung by the Nepali voice', JSON.stringify(out.roman));
  check(out.english?.used === 'synth' && out.english?.lang === 'en' && out.back?.used === 'clear', 'switching the language mid-session renders again', JSON.stringify([out.english, out.back]));
  check(out.mixed?.used === 'clear' && requests.includes(KOKORO_URL), 'mixed Nepali and English lines use both voices', JSON.stringify(out.mixed));
  check(out.male?.used === 'clear' && requests.some((u) => /chitwan/.test(u)), 'the male voice loads the male model', JSON.stringify(out.male));
  check(out.hindi?.used === 'clear' && out.toasts.some((t) => /Hindi lines are sung with the Nepali voice/.test(t)), 'Hindi is sung by the Nepali voice with a note', JSON.stringify(out.hindi));
  check(out.cancel === 'AbortError' && out.afterCancel === 'clear', 'cancelling works and the next render is fine', `${out.cancel} / ${out.afterCancel}`);
  check(out.twoAtOnce.every((u) => u === 'clear'), 'two renders at once, both voices', out.twoAtOnce.join(','));
  check(out.long === 'clear', 'a long line with numbers, empty lines and dandas is sung', out.long);
  const count = (re) => requests.filter((u) => re.test(u)).length;
  check(count(/ne_NP-google-medium\.onnx$/) === 1 && count(/ne_NP-chitwan-medium\.onnx$/) === 1 && count(/piper_phonemize\.data$/) === 1 && count(/ort-wasm-simd-threaded\.wasm$/) === 1,
    'each file is downloaded once', `google ${count(/google-medium\.onnx$/)}, chitwan ${count(/chitwan-medium\.onnx$/)}, data ${count(/phonemize\.data$/)}, ort ${count(/threaded\.wasm$/)}`);

  // Plays on the Create page.
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('.studio');
  await clickText(page, '.seg button', 'Custom');
  await page.type('textarea[aria-label="Lyrics"]', '[Verse]\nमेरो देश नेपाल\nma timilai maya garchhu');
  await clickText(page, 'button.create-btn', 'Create');
  await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 240000 });
  await page.waitForFunction(() => document.querySelector('.player .line-now') !== null, { timeout: 30000 });
  await sleep(1500);
  const t2 = await page.$eval('.player .seek span', (e) => e.textContent);
  const played = await page.evaluate(async () => {
    const { cached } = await import('/js/ui/songs.js');
    const { listSongs } = await import('/js/store/library.js');
    const all = await listSongs();
    return cached(all[0].id)?.vocal;
  });
  check(t2 !== '0:00' && played?.used === 'clear', 'stand-in voice: a song made on Create is sung by the Nepali voice and plays', `${t2} ${JSON.stringify(played)}`);

  // A second visit: the voice comes from the browser's cache.
  const before = requests.length;
  await page.goto(base + '/index.html#/');
  await page.waitForSelector('.hero h1');
  const again = await page.evaluate(async () => {
    const songs = await import('/js/ui/songs.js');
    return (await songs.renderSong(songs.makeSong({ genre: 'pop', engine: 'lite', seed: 21, duration: 15, lyrics: '[Verse]\nमेरो देश नेपाल' }))).vocal.used;
  });
  const fresh = requests.slice(before).filter((u) => /huggingface|piper_phonemize\.(wasm|data)|threaded\.wasm/.test(u));
  check(again === 'clear' && fresh.length === 0, 'the second visit loads the voice from the cache', `${again}; ${fresh.join(' ')}`);
  check(await page.evaluate(() => window.__csp.length === 0), 'stand-in voice: no CSP violations', JSON.stringify(await page.evaluate(() => window.__csp)));
  check(errors.length === 0, 'stand-in voice: no console errors', errors.slice(0, 3).join(' | '));
  await ctx.close();
}

await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
