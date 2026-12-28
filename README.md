# ZECOMPOSER

A free music studio that runs in your browser. Describe a song, or write your own lyrics, and ZECOMPOSER composes it with singing, drums, bass, chords and melody. Then split it into stems, make a lyric video, generate sound effects and export everything.

- **Free to use and free to host.** It is a static site: no server, no database, no accounts, no API keys.
- **Private.** Songs are made on the user's own device. Nothing is uploaded.
- **Optional real AI.** A studio can run the companion AI server on its own computer with free open models (ACE-Step for songs with realistic vocals, Demucs for stems, Ollama for lyrics, AudioLDM2 for sound effects). See [server/README.md](server/README.md).

## Features

| Feature | In the browser (default) | With the optional local AI server |
|---|---|---|
| AI song generator, Simple mode (describe it) | Full: many genres incl. Nepali folk, moods, tempo/key/instrument hints from the text | ACE-Step text-to-song |
| Custom mode (title, style, your own lyrics, tempo, key, scale, seed) | Full | ACE-Step with your lyrics |
| Vocals | Synthesised singing that follows the lyrics (sounds synthetic, not human), or **Clear words (beta)**: your lyrics spoken by a small voice model and tuned onto the melody, in English or **Nepali** | Realistic AI vocals (ACE-Step) |
| Sing in my own voice (Voice studio) | Voice **matching**: the melody moves into your recorded range and the singer is tuned toward your voice | Real voice clone of your own recorded voice (Seed-VC, GPU recommended) |
| Instrumental mode | Full | Full |
| Two versions per click, engines Lite / Studio / Wild | Full | One version per request |
| Extend, remix, cover in another genre | Full | Extend, if the installed ACE-Step supports it |
| Lyrics generator (2 versions) | Full, English | Ollama, more languages |
| Vocal remover / stem splitter | Perfect stems for songs made here; classic DSP splitter for uploads (2 or 4 stems) | Demucs, much cleaner on uploads |
| Stem mixer (mute/solo while playing) | Full | — |
| Lyric video (vertical, square, wide) | Full, MP4 or WebM, records in real time | — |
| Sound effects from text | 30 procedural types with variations | AudioLDM2 (non-commercial weights) |
| Downloads | MP3, WAV, stems ZIP, vocals, instrumental, MIDI, cover art PNG, lyrics TXT, certificate of creation PDF | Audio of AI songs |
| Library, favourites, search, backup and restore | Full (IndexedDB in the browser) | Stores AI audio too |
| Share links | Full: the link holds the song settings and the receiver's browser composes it | — |
| Explore genres and moods, help and FAQ | Full | — |

### Clear words (beta)

The built-in voice sings on vowels, so the words are hard to make out. Turn on **Vocal style: Clear words** (Settings, or the Voice area on the Create page) and the lead vocal sings the actual words: a small text-to-speech model ([Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX), Apache-2.0, run with [kokoro-js](https://www.npmjs.com/package/kokoro-js)) speaks each lyric line in your browser, and each syllable is then stretched to its note and moved to the note's pitch (TD-PSOLA, `js/audio/psola.js`), like auto-tune. Harmony and ad-lib voices stay the built-in synth.

Honest limits: it sounds robotic and heavily auto-tuned, not like a singer; it sings English and Nepali only (lines in other scripts are sung by the built-in voice); syllables can land on the wrong note when the voice says a word with more or fewer syllables than the lyrics suggest; and the first use downloads about 90 MB once (the app asks first), which the browser then keeps. Rendering takes longer: each distinct line is spoken once (then kept), and how long that takes depends on the device. If the download fails (offline, blocked, an old browser), songs use the built-in voice and a message says why.

#### Nepali singing

With Clear words on, **Lyrics language** (under Vocal style, in Settings and in the Voice area on Create) picks who sings the words: **Auto** (the default), **English** or **Nepali**.

- **What to type.** Devanagari (`म तिमीलाई माया गर्छु`) or romanized Nepali (`ma timilai maya garchhu`). Romanized lines are turned into Devanagari first (`js/core/nepali.js`): common words come from a small dictionary of their usual spellings; for the rest write **aa**, **ee** (or ii) and **oo** (or uu) for the long vowels, **chh**, **kh**, **gh**, **th**, **dh**, **bh**, **ph**, **sh** for those letters, a capital **T**, **D**, **N** or **S** inside a word for ट ड ण ष (`baTo`), and **~** after a vowel for a chandrabindu (`haa~so`). A single "a" inside a word is अ, so `jahaj` comes out जहज: write `jahaaj` for जहाज. Dandas (। ॥) are pauses; numbers are left out (write them as words).
- **Auto** sings Devanagari lines, and Latin lines that look like romanized Nepali, with the Nepali voice, and everything else with the English voice. If the style or prompt says Nepali ("Nepali folk", "lok dohori"), Latin lines are Nepali unless they are plainly English. Pick **Nepali** or **English** when Auto guesses wrong. Hindi in Devanagari is sung by the Nepali voice too (the closest one there is), with a note.
- **The voices.** [Piper](https://github.com/rhasspy/piper) voices for Nepali from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices/tree/main/ne/ne_NP): the female voice is `ne_NP-google-medium` (trained on Google's OpenSLR 43 Nepali recordings, **CC BY-SA 4.0**: credit "Nepali voice trained on OpenSLR 43, © Google, CC BY-SA 4.0"), the male voice `ne_NP-chitwan-medium` (trained on the Chitwan 1.0 dataset, **CC0**). Both may be used commercially. They run in your browser with [onnxruntime-web](https://www.npmjs.com/package/onnxruntime-web) (MIT) and the espeak-ng phonemizer compiled to WebAssembly ([@diffusionstudio/piper-wasm](https://www.npmjs.com/package/@diffusionstudio/piper-wasm); espeak-ng is GPL-3.0 and runs as its own program in a worker).
- **Download.** About 105 MB for the female voice or 95 MB for the male one (about 30 MB of that is the runtime, shared by both), each once, when a song first needs it, after you agree ("Download the Nepali voice"). It is kept in the browser's cache. If it can't load, Nepali lines are sung by the built-in voice and a message says why.

### Voice studio: sing in your own voice

Open **Voice** in the menu (`#/voice`), tick **"This is my own voice. I'm recording myself, and I won't use this to imitate anyone else."**, and record yourself reading a short consent sentence with today's date, then a few spoken and sung phrases (15 to 30 seconds; it stops at 30). The take is checked for length, level and clipping, and stays in this browser (IndexedDB, a database of its own). **Delete my voice** removes it, its measurements and any cloned vocals.

- **In the browser: voice matching, not cloning.** The take is measured on your device: your pitch (our own YIN tracker), your comfortable range ("Your comfortable range: A2 to E4"), roughly where your vowel resonances sit (LPC) and a spectral tilt. On Create, **Sing in: My voice** then moves the song's vocal line into your range by whole octaves (and, only when octaves aren't enough, a nearby key for the whole song), picks the lower or higher built-in singer from your recording and scales its vowel resonances toward yours. With Clear words the speaking voice is picked the same way, but its resonances aren't scaled. It still sounds like the built-in singer, not like you: no model in a browser can clone a voice and sing with it today.
- **Real cloning needs your own local AI server.** With the optional server and [Seed-VC](https://github.com/Plachtaa/seed-vc) installed on your computer (a GPU is strongly recommended), Create offers **Clone with my local AI server (real clone)**: the song's vocals and your take go to that server only, it re-sings the vocals in your voice, and the app mixes them back with the other stems. Seed-VC is GPL-3.0 and a separate install that ZECOMPOSER's code never includes or imports; see [server/README.md](server/README.md).
- **Consent rule: your own voice only.** Recording needs the consent box, comes only from the microphone (there is no file upload, so nobody else's recording can be used), and the server refuses a conversion without the consent field. Nothing is uploaded except to your own local AI server, and only when you turn cloning on.
- Songs remember the voice they were made with. If it is deleted or recorded again, they use the built-in voice and say so. Share links and backups never carry your voice. The certificate PDF of a song in your voice says "Matched to the creator's own recorded voice" or "Cloned with consent".
- The Vercel headers allow the microphone for the site itself (`Permissions-Policy: microphone=(self)`); GitHub Pages sets no such header. Recording needs https or localhost.

Honest limits: the built-in voice is a formant synthesiser, so it sings the words but does not sound like a person, and the DSP stem splitter lets centred instruments leak into the vocals. The local AI server fixes both if you have the hardware. Its ACE-Step and AudioLDM2 adapters follow those models' documented APIs but have not yet been run on a real GPU. Songs are capped at 10 minutes.

## Run it locally

Any static file server works. From the project folder:

```bash
python3 -m http.server 8080
# then open http://localhost:8080
```

or `npx serve .`. Opening `index.html` straight from disk does not work, because browsers block ES modules on `file://`.

Browsers: recent Chrome, Edge, Firefox or Safari. Lyric videos come out as MP4 in Chrome, Edge and Safari, and as WebM in Firefox.

## Live site

**https://th-kamran.github.io/zemu/** is live on GitHub Pages and updates on every push to `main`. Everything in the "In the browser" column below works there for every visitor, with nothing to install.

The Vercel project at https://zemu-seven.vercel.app/ is meant to deploy from `main` too. If it shows a 404, the Vercel project isn't linked to this repository yet: in Vercel open the project → Settings → Git → connect `th-kamran/zemu`, then redeploy.

## Deploy for free

It is plain static files with no build step, so any static host works.

- **Vercel:** import the repository, framework preset "Other", leave the build command empty, output directory `.` (the project root). `vercel.json` already sets this (it skips the install and build, serves the project root and adds a few security headers), and `.vercelignore` leaves the server and tests out of the deploy. Every push to `main` redeploys.
- **Netlify or Cloudflare Pages:** no build command, publish directory `.`.
- **GitHub Pages (what the live site uses, no extra account):** Settings → Pages → Source "Deploy from a branch" → branch `main`, folder `/ (root)` → Save. The site then appears at https://th-kamran.github.io/zemu/ within a minute or two and updates on every push to `main`. The empty `.nojekyll` file makes Pages serve the files as they are.

The page loads its fonts from Google Fonts and falls back to system fonts without them.

### What runs where

| Runs in every visitor's browser (on the live site) | Needs the optional AI server on a computer you control |
|---|---|
| Song generator, lyrics, extend/remix/cover, stems of songs made here, upload splitter (DSP), lyric videos, sound effects, all downloads, library, share links | Realistic AI vocals (ACE-Step), Demucs stem splitting, Ollama lyrics, AudioLDM2 sound effects |

The host only serves the static files; it never runs the AI models. The AI server runs on your own computer (or a studio machine). The live site can talk to it from that same computer: open **Settings → Local AI server** and press **Test connection**. `https://th-kamran.github.io` and `https://zemu-seven.vercel.app` are in the server's default allowed origins. Chrome may ask to allow the site to reach devices on your network; Safari may block an `https` page from calling a local `http` server, in which case run the studio locally too (`python3 -m http.server 8080`). If the server is off or unreachable, the app says so on the Settings page and every feature falls back to the built-in browser engine.

## Offline and install

After the first visit the studio works without internet, and it can be installed as an app (Chrome or Edge: the install icon in the address bar; Android: menu → Install app; iPhone and iPad: Share → Add to Home Screen). Help → Offline & install and Settings → Offline and install explain it to users.

- `sw.js` is a service worker. It saves every app file (the list `PRECACHE` in `sw.js`) and answers network first with a 3-second timeout, falling back to the saved copy, so a new deploy shows up at once online. Google Fonts are kept stale-while-revalidate in their own cache. Other sites, the local AI server, non-GET requests and failed answers are never cached.
- **After adding, renaming or deleting a file under `js/`, `css/`, `vendor/` or `assets/`, run `npm run precache`** to update the list; `npm test` fails until you do. The same command keeps the `modulepreload` links in `index.html` in step with the modules `js/app.js` imports, so run it after changing an `import` line in those modules too. Changing the list, or `VERSION` in `sw.js`, makes a new cache, and the old one is deleted when the new worker takes over. Users then see "A new version is ready" with a Reload button.
- The worker registers only on https or localhost, with relative paths, so it works at a site root (Vercel) and under `/zemu/` (GitHub Pages). The library stays in the browser's IndexedDB either way.

## Optional local AI server

```bash
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r server/requirements.txt -r server/requirements-models.txt
pip install git+https://github.com/ace-step/ACE-Step.git
ollama pull llama3.2                                     # after installing Ollama from ollama.com
python -m server                                          # listens on http://127.0.0.1:8765
```

Then in the app open **Settings → Local AI server**, turn it on and press **Test connection**. Hardware, licences, environment variables and security notes are in [server/README.md](server/README.md). By default it listens only on your own computer and answers only the web origins you allow.

## Project layout

```
index.html, css/app.css      app shell and design system
sw.js, manifest.webmanifest  offline service worker and install manifest (js/pwa.js registers it)
js/app.js                    router, home page, shared-song page
js/pages/                    create, voice, lyrics, stems, video, sfx, library, explore, help, settings
js/ui/                       DOM helpers, player, song cards and dialog, rendering and downloads
js/core/                     music theory, prompt parser, lyrics writer, composer (seeded)
js/audio/                    synth instruments, singing voice, Clear words voice, renderer, sound effects, stem splitter
js/export/                   WAV, MP3 (lamejs), MIDI, ZIP, PDF certificate
js/media/                    cover art, lyric video
js/store/                    library (IndexedDB), settings, share links
js/ai/local.js               client for the optional local AI server
server/                      optional FastAPI server for open models
test/                        unit tests and headless-browser tests
vendor/                      lamejs (LGPL-3.0)
```

## How it works

1. The prompt parser turns a description into settings: genre, mood, tempo, key, voice and topic.
2. The composer builds a full score from the settings and a seed: sections from the lyrics, chord progressions, drum patterns, bass lines, arpeggios, a motif-based lead and a vocal melody fitted to the syllables. The same settings and seed always give the same song, which is why share links and the library only store settings.
3. The renderer plays the score through Web Audio synth instruments in an `OfflineAudioContext`, faster than real time, with each part on its own channels, so stems come out of the same pass.
4. The mix is balanced by loudness, limited, and handed to the player and the exporters.

## Tests

GitHub Actions runs the unit and server tests on every push and pull request (`.github/workflows/test.yml`).

```bash
npm install                      # puppeteer for the browser tests (dev only)
npm test                         # unit tests: exports and hardening
npm run test:render              # renders songs in headless Chrome and checks the audio
npm run test:ui                  # end to end: create, play, every download, share links, all pages
npm run test:a11y                # accessibility and phone layout: axe-core, tap targets, keyboard, at 360/768/1280 px
npm run test:offline             # service worker: works offline, under /zemu/, on a hanging network, update toast
npm run test:clear               # Clear words: asks before the download, falls back when blocked, sings with a stand-in voice
npm run test:nepali              # Nepali singing: the real runtime with a stand-in voice, Devanagari and romanized lyrics, fallbacks
npm run test:voice               # Voice studio with a fake microphone: consent, record, analyse, save, sing in My voice, clone via a stand-in server, delete
python -m pytest server/tests    # local AI server (pip install -r server/requirements.txt pytest)
```

## Licences and ownership

- ZECOMPOSER's own code has no licence file yet, so by default all rights are reserved by the repository owner.
- `vendor/lame.min.js` is lamejs, LGPL-3.0 (see `vendor/LICENSE-lamejs.txt`).
- Clear words loads kokoro-js (Apache-2.0) from the jsDelivr CDN and the Kokoro-82M model (Apache-2.0) from Hugging Face at run time; neither is stored in this repository.
- Nepali singing loads onnxruntime-web 1.20.1 (MIT) and piper-phonemize (@diffusionstudio/piper-wasm 1.0.0, MIT, with espeak-ng inside, GPL-3.0) from jsDelivr, and the Piper voices `ne_NP-google-medium` (data CC BY-SA 4.0, Google, OpenSLR 43; give credit) and `ne_NP-chitwan-medium` (data CC0) from Hugging Face at run time; none of them is stored in this repository. Meta's MMS Nepali voice was not used: it is CC BY-NC 4.0 (non-commercial).
- Music made by the built-in engine is generated from code, with no samples or recordings of other works. ZECOMPOSER claims no ownership of it. This is not legal advice.
- Local AI models have their own licences: ACE-Step Apache-2.0, Demucs MIT, AudioLDM2 weights CC BY-NC-SA 4.0 (non-commercial), Ollama MIT plus the licence of the model you pull, Seed-VC GPL-3.0 (run as a separate program from your own copy; not part of this repository).

Design decisions and the reasons for them are in [DECISIONS.md](DECISIONS.md).
