// Clear words in headless Chrome.
// Usage: node test/clear-voice-browser.mjs   (needs: npm i -D puppeteer)
// 1. The download is asked about first (about 90 MB); Cancel keeps the synth.
// 2. With the voice blocked (offline, a firewall), a song still renders and
//    plays with the built-in voice, and a toast says why.
// 3. With a stand-in voice served in place of the real library (the real
//    90 MB model can't be fetched in tests), the worker loads it, the song
//    renders with the clear lead, progress shows, cancelling works and
//    Devanagari lyrics keep the built-in voice until the Nepali voice is
//    downloaded (test/nepali-voice-browser.mjs). No CSP violations anywhere.
import puppeteer from 'puppeteer';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const KOKORO_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.0/dist/kokoro.web.js';
// A stand-in for the voice library: the same API, and "speech" made of one
// synthetic vowel per syllable (with a noise burst for a consonant).
const FAKE_KOKORO = `
export class KokoroTTS {
  static async from_pretrained(id, { progress_callback } = {}) {
    for (let i = 1; i <= 5; i++) {
      progress_callback && progress_callback({ status: 'progress', file: 'onnx/model_quantized.onnx', loaded: i * 18e6, total: 92e6 });
      await new Promise((r) => setTimeout(r, 120));
    }
    self.__fakeVoiceCalls = 0;
    return new KokoroTTS();
  }
  async generate(text, { voice } = {}) {
    const sr = 24000, parts = [];
    let k = 0;
    const push = (n, f) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = f(i, n); parts.push(a); };
    push(2000, () => 0);
    for (const w of String(text).toLowerCase().split(/\\s+/).filter(Boolean)) {
      const syl = w.match(/[^aeiouy]*[aeiouy]+[^aeiouy]*/g) || [w];
      for (const s of syl) {
        if (/^[^aeiouy]/.test(s)) { let seed = ++k; push(900, (i, n) => { seed = (seed * 1103515245 + 12345) >>> 0; return ((seed / 2 ** 32) * 2 - 1) * 0.02 * Math.min(1, i / 60, (n - i) / 60); }); }
        const f0 = voice && voice.startsWith('am') ? 120 : 190;
        let ph = 0, y1 = 0, y2 = 0;
        const r = Math.exp(-Math.PI * 90 / sr), c = 2 * r * Math.cos(2 * Math.PI * 700 / sr);
        push(2600 + 300 * s.length, (i, n) => { ph += f0 / sr; let e = 0; if (ph >= 1) { ph -= 1; e = 1; } const y = e + c * y1 - r * r * y2; y2 = y1; y1 = y; return y * 0.05 * Math.min(1, i / 300, (n - i) / 300); });
        push(300, () => 0);
      }
      push(1200, () => 0);
    }
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return { audio: out, sampling_rate: sr };
  }
}`;

let failed = 0;
const check = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });

async function openPage(mode) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  const voiceRequests = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource|net::/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.evaluateOnNewDocument(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    // Every toast shown, even ones gone by the time we look.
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
      voiceRequests.push(u);
      if (mode === 'fake' && u === KOKORO_URL) {
        req.respond({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: FAKE_KOKORO });
      } else req.abort('blockedbyclient');
      return;
    }
    if (!u.startsWith(base)) { req.abort('blockedbyclient'); return; }
    req.continue();
  });
  return { page, errors, voiceRequests };
}
async function clickText(page, sel, text) {
  const ok = await page.evaluate((sel, text) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(text) && e.offsetParent !== null);
    if (el) el.click();
    return !!el;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} with "${text}"`);
}
const toasts = (page) => page.evaluate(() => window.__toasts.slice());

// ---------- 1. asking first ----------
{
  const { page, errors, voiceRequests } = await openPage('block');
  await page.goto(base + '/index.html#/settings');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.vocal-style');
  check(await page.$eval('.vocal-style', (e) => /Built-in synth/.test(e.textContent) && /Clear words \(beta\)/.test(e.textContent)), 'Settings shows the vocal style choice');
  await clickText(page, '.vocal-style button', 'Clear words');
  await page.waitForSelector('.modal');
  check(await page.$eval('.modal', (m) => /90 MB/.test(m.textContent)), 'the download size is shown before downloading');
  await clickText(page, '.modal button', 'Cancel');
  await page.waitForFunction(() => !document.querySelector('.modal'));
  const kept = await page.evaluate(() => ({
    pressed: [...document.querySelectorAll('.vocal-style button')].find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent,
    saved: JSON.parse(localStorage.getItem('zecomposer.settings') || '{}').vocalStyle || 'synth',
  }));
  check(kept.pressed === 'Built-in synth' && kept.saved === 'synth', 'Cancel keeps the built-in voice', JSON.stringify(kept));
  check(voiceRequests.length === 0, 'nothing downloaded before agreeing', String(voiceRequests.length));
  await clickText(page, '.vocal-style button', 'Clear words');
  await page.waitForSelector('.modal');
  await clickText(page, '.modal button', 'Download');
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /could not load|connection/.test(t.textContent)), { timeout: 30000 });
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem('zecomposer.settings')));
  check(s.vocalStyle === 'clear' && s.clearConsent === true, 'agreeing saves Clear words', JSON.stringify({ v: s.vocalStyle, c: s.clearConsent }));
  check(voiceRequests.some((u) => u === KOKORO_URL), 'agreeing starts the download');
  check(errors.length === 0, 'settings: no console errors', errors.slice(0, 3).join(' | '));
  await page.close();
}

// ---------- 2. voice blocked ----------
{
  const { page, errors } = await openPage('block');
  await page.goto(base + '/index.html#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, vocalStyle: 'clear', clearConsent: true })));
  await page.goto(base + '/index.html#/create');
  await page.waitForSelector('.studio');
  await clickText(page, '.seg button', 'Custom');
  check(await page.$eval('.panel', (p) => /Vocal style/.test(p.textContent)), 'Create shows the vocal style choice');
  await page.type('textarea[aria-label="Lyrics"]', '[Verse]\nWalking down the open road\nSinging every word I know\n[Chorus]\nHold on to the light');
  await clickText(page, 'button.create-btn', 'Create');
  await page.waitForFunction(() => document.querySelectorAll('.song').length >= 1, { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('.song.pending') && !document.querySelector('.create-btn[disabled]'), { timeout: 240000 });
  await page.waitForFunction(() => document.querySelector('.player .line-now') !== null, { timeout: 30000 });
  await sleep(1500);
  const t1 = await page.$eval('.player .seek span', (e) => e.textContent);
  check(t1 !== '0:00', 'blocked voice: the song renders and plays', t1);
  const ts = (await toasts(page)).join(' | ');
  check(/Clear words voice could not load|needs a connection/.test(ts) && /built-in voice/.test(ts), 'blocked voice: a toast says why', ts.slice(0, 200));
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
  await page.close();
}

// ---------- 3. stand-in voice ----------
{
  const { page, errors, voiceRequests } = await openPage('fake');
  await page.goto(base + '/index.html#/');
  await page.evaluate(() => localStorage.setItem('zecomposer.settings', JSON.stringify({ engine: 'lite', versions: 1, vocalStyle: 'clear', clearConsent: true })));
  await page.reload();
  await page.waitForSelector('.hero h1');
  const out = await page.evaluate(async () => {
    const songs = await import('/js/ui/songs.js');
    const make = (lyrics, extra = {}) => songs.makeSong({ genre: 'pop', engine: 'lite', seed: 11, duration: 20, lyrics, voice: 'female', ...extra });
    const res = {};
    const progress = [];
    const t0 = performance.now();
    const a = make('[Verse]\nWalking down the open road\nSinging every word I know');
    const r = await songs.renderSong(a, { onProgress: (v) => progress.push(v) });
    res.ms = Math.round(performance.now() - t0);
    res.vocal = r.vocal;
    res.progressRises = progress.length > 5 && progress.every((v, i) => i === 0 || v >= progress[i - 1] - 1e-9) && progress.at(-1) === 1;
    let e = 0; const v = r.stems.vocals[0]; for (let i = 0; i < v.length; i += 64) e += v[i] * v[i];
    res.vocalsEnergy = e;
    // The same song with the built-in voice sounds different.
    const { setSettings } = await import('/js/store/settings.js');
    setSettings({ vocalStyle: 'synth' });
    const rs = await songs.renderSong(a);
    let d = 0; for (let i = 0; i < v.length; i += 64) d += Math.abs(v[i] - rs.stems.vocals[0][i]);
    res.differs = d > 1 && rs.vocal.used === 'synth';
    setSettings({ vocalStyle: 'clear' });
    // Cancelling a Clear words render, then rendering again.
    const b = make('[Verse]\nRunning through the summer rain', { seed: 12 });
    const c = new AbortController();
    const p = songs.renderSong(b, { signal: c.signal });
    setTimeout(() => c.abort(), 50);
    try { await p; res.cancel = 'finished'; } catch (err) { res.cancel = err.name; }
    const rb = await songs.renderSong(b);
    res.afterCancel = rb.vocal.used;
    // Two songs at once (both versions on the Create page).
    const [x, y] = await Promise.all([songs.renderSong(make('[Verse]\nHold on to the light', { seed: 13 })), songs.renderSong(make('[Verse]\nHold on to the light', { seed: 14, voice: 'male' }))]);
    res.twoAtOnce = [x.vocal.used, y.vocal.used];
    // Devanagari: the built-in voice, no error.
    const h = await songs.renderSong(make('[Verse]\nमेरा दिल तेरा है', { seed: 15 }));
    res.hindi = h.vocal;
    res.toasts = window.__toasts.slice();
    return res;
  });
  check(out.vocal?.used === 'clear', 'stand-in voice: the song renders with the clear lead', JSON.stringify(out.vocal) + ` in ${out.ms} ms`);
  check(out.vocalsEnergy > 1, 'stand-in voice: the vocals stem has sound', String(out.vocalsEnergy));
  check(out.progressRises, 'stand-in voice: progress only goes up and ends at 100%');
  check(out.differs, 'stand-in voice: turning it off brings back the built-in voice');
  check(out.cancel === 'AbortError' && out.afterCancel === 'clear', 'stand-in voice: cancelling works and the next render is fine', `${out.cancel} / ${out.afterCancel}`);
  check(out.twoAtOnce.every((u) => u === 'clear'), 'stand-in voice: two renders at once, both voices', out.twoAtOnce.join(','));
  check(out.hindi?.used === 'synth' && out.toasts.some((t) => /download the Nepali voice/.test(t)), 'stand-in voice: Devanagari keeps the built-in voice (Nepali voice not downloaded) with a toast', JSON.stringify(out.hindi));
  check(voiceRequests.filter((u) => u === KOKORO_URL).length === 1, 'the voice library is fetched once', String(voiceRequests.length));
  check(await page.evaluate(() => window.__csp.length === 0), 'stand-in voice: no CSP violations', JSON.stringify(await page.evaluate(() => window.__csp)));
  check(errors.length === 0, 'stand-in voice: no console errors', errors.slice(0, 3).join(' | '));
  await page.close();
}

await browser.close();
server.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
