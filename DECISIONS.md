# Decisions

Choices made while building ZECOMPOSER, and why. Each can be revisited.

## 1. Browser-first engine, optional local AI server
**Choice:** every feature works in the browser with procedural synthesis; real AI models run on an optional server on the studio's own computer.
**Why:** the brief was "free" with every feature. Hosted AI music APIs cost money per song and need accounts. A static site is free to host anywhere, and free open models (ACE-Step, Demucs, Ollama, AudioLDM2) can run locally when a GPU is available.
**Trade-off:** the built-in singing voice sounds synthetic and the built-in stem splitter is DSP, not ML.

## 2. Songs are stored as settings + seed
**Choice:** the library and share links keep the song settings and a seed, not audio. Audio is rendered again when needed.
**Why:** a song is a few KB instead of tens of MB, share links need no server, and backups stay small. Only local-AI songs keep audio.

## 3. Two versions per click
**Choice:** Create makes two versions (same title and lyrics, different seeds), changeable to one in Settings. When a length is set and version 2's tempo fits fewer lines in that time, version 2 keeps only the lines it sings, so its lyrics always match what you hear.
**Why:** this matches how AI song tools are used: pick the better take.

## 4. Song length capped at 10 minutes
**Choice:** compositions longer than 10 minutes are trimmed, keeping the outro.
**Why:** a share link or pasted lyrics could otherwise ask for an hours-long render and crash the tab.

## 5. Design language
**Choice:** warm gradient mesh and floating pill nav (Capgen), bold tight headlines with one italic serif accent word (AuraBio), white 28px-radius cards and letter-spaced eyebrows (Zeyks Book), navy studio panels with an orange-red accent and segmented tabs (GoRide). Fonts: Plus Jakarta Sans, Inter and Instrument Serif.
**Why:** the brief asked to combine the four sites' designs.

## 6. No accounts or cloud storage
**Choice:** the library lives in the browser (IndexedDB) with JSON backup and restore.
**Why:** free to run, private, and works offline once loaded. Cloud sync would need a paid backend or accounts.

## 7. Repository name
**Choice:** the repository is `th-kamran/zemu`; the app keeps the name ZECOMPOSER.
**Why:** Kamram renamed the repository on 18 Dec 2026. The product name was not asked to change.

## 8. Songs follow the requested length, and choruses get a harmony voice (Dec 18)

**Choice:** when a song has a target length, the composer now fits the song to it (whole bars and sections, phrases still end on the home note), and vocal songs get a quieter harmony voice in choruses.
**Why:** a 30-second request used to come out at about 70 seconds, and vocal songs ignored the length entirely. The harmony makes choruses lift.
**Trade-off:** songs are rebuilt from their settings and seed, so songs saved and share links made before this change now sound a little different. New songs are stable again from here on. Custom mode with your own lyrics still lets the lyrics decide the structure.

## 9. Your own [Intro] and [Outro] stay where you put them (Dec 18)
**Choice:** when a length is set, a sung intro is never doubled, and anything added to reach the length (a solo, chorus repeats, breaks, extend) goes before a sung outro. Remixes and covers keep only the lyric lines they sing.
**Trade-off:** shared or saved songs whose lyrics had their own [Intro] or [Outro] plus a length now sound different. Other songs are unchanged.

## 10. Melodies follow the chords, solos are real sections (Dec 18)
**Choice:** a repeated vocal or lead line now fits the chords under each repeat, instrumental solos are their own section instead of eight bars of break, lead notes stay in the key, the 10-minute cap keeps a sung outro, and trimmed lyrics keep your own tag names like [Hook].
**Trade-off:** many saved songs and share links, mostly instrumentals, now sound a little different. Same settings and seed still give the same song from here on.

## 11. Accessibility and phones (Dec 18)
**Choice:** every page has one h1, controls are at least 40 px on phones, links in text are underlined, menus open above dialogs, and reduced-motion settings are respected. `npm run test:a11y` checks every page at 360, 768 and 1280 px with axe-core.

## 12. Long songs are arranged, ad-libs are backing vocals (Dec 18)
**Choice:** short lyrics stretched to a long length sing every section first, then vary the chorus repeats (solo, sung bridge, interlude, half-time, airy, a stripped breakdown and build-up, a key lift in pop, rock and ballad styles). Lines like (oh yeah) are echoed by a quieter backing voice; (x2) and [Chorus x2] repeat instead of being sung.
**Trade-off:** many saved songs with a length or extensions sound different; the same settings and seed still give the same song.

## 13. Offline and installable (Dec 18)
**Choice:** a service worker saves every app file so the studio opens and makes songs with no connection, and it can be installed as an app. Pages and files are network first, so a new deploy shows up straight away online, with a "new version" prompt.
**Rule for contributors:** after adding, renaming or deleting a file under js/, css/, vendor/ or assets/, run `npm run precache` (the tests fail otherwise).

## 14. GitHub Pages is the live host (Dec 18)
**Choice:** https://th-kamran.github.io/zemu/ serves `main` with no build and no extra account, and was checked live (a song made and played, phone width). The Vercel project stays set up in `vercel.json`, but it shows a 404 until it is linked to the repository in Vercel's settings, which only the owner can do.
**Trade-off:** none for visitors; both hosts serve the same files.

## 15. Key changes only where they suit, MIDI lyrics from the lead (Dec 18)
**Choice:** with the Studio engine, a song that isn't arranged moves up a tone for its last chorus only in the styles where that suits them (the same list as decision 12); lo-fi, trap, ambient and other loop or drone styles stay in one key. Wild still changes key in any style. Only songs that used to change key sound different. MIDI downloads carry lyric events from the lead voice only, so karaoke players and DAWs show one clean line; ad-libs stay on their own named track without words.

## 16. Production polish (Dec 28)
**Choice:** the first screen loads faster on phones: the file writers (WAV, MP3, MIDI, ZIP, PDF) load on the first download, the start-up modules are preloaded in parallel, web fonts no longer hold up the first paint (`display=optional`, so text never jumps when they arrive) and the footer waits below the fold. Lighthouse on a simulated slow phone went from 84 to 94 for speed, with 100 for accessibility, best practices and search. Shared links now show a title, description and preview picture. A friendly 404 page and Vercel cache and security headers were added.
**Trade-off:** on a first visit with a slow connection the page may show system fonts until the next visit.

## 17. Clear words: a speaking voice tuned onto the melody (Dec 28)
**Choice:** songs should sing the words of their lyrics. No singing model runs in browsers yet, so an optional **Vocal style: Clear words (beta)** speaks each lyric line with a small text-to-speech model (Kokoro-82M, 8-bit, about 90 MB, Apache-2.0, through kokoro-js 1.2.0 loaded from jsDelivr in a worker) and moves each syllable onto its note with our own TD-PSOLA pitch shift and time stretch (`js/audio/psola.js`, no dependency; signalsmith-stretch is MIT but WebAssembly, harder to test in Node and larger than needed). Syllables are cut where the loudness dips and the next sound starts, with exactly one piece per note; consonants are kept at speaking speed and only the voiced middle is held and tuned. Spoken lines are cached by text and voice (up to 48 MB). The clear lead goes through the lead track's own effects; harmony and ad-libs stay the built-in synth.
**Safety nets:** off by default; the app asks before the download and shows its size; the model stays in the browser's own cache, not the app's offline cache. If it can't load (offline, blocked, no WebAssembly, a download that stalls for 90 s or takes over 3 minutes) or a line isn't in Latin letters, those notes are sung by the built-in voice and a message says why; rendering never fails because of it. Songs with Clear words off render exactly as before.
**CSP:** `script-src` adds `https://cdn.jsdelivr.net` (the library and the ONNX runtime it loads) and `'wasm-unsafe-eval'` (WebAssembly). The library version is pinned in the address, since a dynamic import can't carry an integrity hash.
**Trade-off:** it sounds robotic and auto-tuned, English only, slower to render, and the first song waits for the download.

## 18. Voice studio: matching in the browser, real cloning only on the user's own server (Dec 28)
**Choice:** a Voice studio page (`#/voice`) records the user's own voice once, from the microphone only (AudioWorklet, raw PCM, no file upload), after a consent box and a spoken consent sentence with the date. The take, the consent and the measurements stay in a separate IndexedDB database (`zecomposer-voice`), so the library's database and version are untouched; Delete removes the take, the measurements and any cloned vocals. Our own code measures it: YIN pitch (range from the 5th to 95th percentile, the "comfortable range" from the 10th to 90th), LPC formants, a spectral tilt and a level check that blocks silent, pitchless or under-6-second takes and warns about quiet, clipped or short ones. **Sing in: My voice** on Create flags the song with the profile's id (`spec.voiceProfile`); rendering then moves the vocal tracks into the range by whole octaves (a key change for the whole song only when octaves leave much of the melody outside and it gains enough), uses the lower or higher built-in singer from the recording, and scales its formants (0.85 to 1.2) toward the user's. This is applied to the finished score (`js/core/voice-fit.js`), so songs without the flag give exactly the same score as before.
**Real clone:** no browser model clones a voice and sings today, so a real clone uses the optional local server: the vocals stem and the take are posted to `/api/voice/convert`, which runs Seed-VC (`seed-uvit-whisper-base`, f0 conditioning) from the user's own checkout in a subprocess. Seed-VC is GPL-3.0; keeping it a separate program that our code never imports keeps ZECOMPOSER's code separate from it. The converted vocals are kept with the song (`song.cloneVocals`, left out of backups) and mixed with the other stems, levelled to the old vocals.
**Safety nets:** the clone needs the server's own `consent=own-voice` field; uploads use the existing streaming validation (named fields, size cap while reading, real audio by its bytes) plus length limits (reference 1 to 30 s, vocals up to 10 minutes). A song whose profile was deleted or recorded again uses the built-in voice with a note; share links never carry the profile. The certificate PDF says when a voice is matched or cloned. `vercel.json` now allows the microphone for the site itself (`microphone=(self)`).
**Trade-off:** matching still sounds like the built-in singer, not like the user; Clear words gets the matched range and base voice but not scaled formants; a real clone needs a GPU and Seed-VC set up by hand.

## 19. Nepali singing: Piper voices for Clear words (Dec 28)
**Choice:** Clear words also sings Nepali, with a Piper voice (VITS, ONNX) from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices/tree/main/ne/ne_NP): the song's female voice uses `ne_NP-google-medium` (18 speakers, 77 MB; trained on Google's OpenSLR 43 Nepali data, **CC BY-SA 4.0**, so credit "Nepali voice trained on OpenSLR 43, © Google, CC BY-SA 4.0"), the male voice `ne_NP-chitwan-medium` (one speaker, 63 MB; Chitwan 1.0 data, **CC0**). Both allow commercial use, which a music studio needs. They run in a classic worker (`js/audio/nepali-worker.js`) with onnxruntime-web 1.20.1 (MIT, one thread, since GitHub Pages can't be cross-origin isolated) and the espeak-ng phonemizer in WebAssembly (`@diffusionstudio/piper-wasm` 1.0.0: MIT wrapper, espeak-ng GPL-3.0 inside, run as its own program and never bundled), both from jsDelivr at pinned versions. Our own code maps phonemes to ids with the voice's own `phoneme_id_map` (longest match first, so the vowel clusters of newer Piper voices work) and returns the phonemes too, so a word-final consonant the voice says without a vowel ("नेपाल", said "nepaal") is held from the vowel before it instead of being stretched onto its own note; halanta letters (र् of गर्छु) are treated the same. The browser libraries for Piper (`@mintplex-labs/piper-tts-web`, `@diffusionstudio/vits-web`, `piper-tts-web`) were not used: they look voices up in a fixed list that lacks the 2025 Chitwan voice, and they use piper-phonemize's built-in id table instead of the voice's.
**Rejected:** Meta's MMS-TTS Nepali (`facebook/mms-tts-npi`, through transformers.js): CC BY-NC 4.0, not for commercial use. No newer browser-ready Nepali voice with a commercial licence was found.
**Lyrics language:** Auto (default), English or Nepali, in Settings and on Create (shown with Clear words). Auto sings Devanagari lines with the Nepali voice, and Latin lines too when a simple word-list detector says they are romanized Nepali, or when the song's style, prompt or title says Nepali (unless the line is plainly English). Romanized lines are turned into Devanagari by our own transliterator (`js/core/nepali.js`: a dictionary of about 200 common words, then rules for aa/ee/oo, aspirates, chh, conjuncts with a halanta, anusvara before k/g, verb endings -cha/-chu as छ/छु). Hindi in Devanagari is sung by the Nepali voice with a note. English stays on Kokoro; each line picks its voice, so a song can mix both.
**Safety nets:** a second, separate consent ("Download the Nepali voice", with sizes and licences shown; about 105 MB female or 95 MB male, of which 30 MB is the shared runtime); only the voice a song needs is downloaded; files stay in Cache Storage (`zemu-nepali-voice-v1`), outside the offline cache. Without consent, or when the voice can't load or stalls, the Nepali lines are sung by the built-in voice with a toast, and the song is sung again once the voice is ready. The language is part of the render's cache key.
**Composer change:** Devanagari dandas (। ॥), Devanagari digits and the abbreviation sign no longer get a note of their own, and a nukta stays with its letter (ज़ was two notes). Only songs whose lyrics have those characters change; English and other seeded songs give the same score as before.
**CSP:** unchanged. The worker is a same-origin script (`worker-src 'self'`); the files it imports and fetches come from jsDelivr and Hugging Face, which `script-src` and `connect-src` already allow, and a worker has no page CSP of its own on GitHub Pages. A host that sends a CSP header for scripts would need the same jsDelivr, `'wasm-unsafe-eval'` and `https:` connect rules for `js/audio/nepali-worker.js`.
**Trade-off:** it is still a speaking voice tuned onto the melody, so it sounds robotic; espeak-ng's Nepali rules are simple, so some words are pronounced a little off; romanized Nepali has no fixed spelling, so the transliterator guesses (a single "a" inside a word is अ: write "aa" for आ); numbers are left out.
