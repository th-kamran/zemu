# ZECOMPOSER local AI server (optional)

The ZECOMPOSER web app makes music entirely in your browser. This optional
server lets you add **real AI models running on your own computer**: full songs
with sung vocals, song extension, stem separation, AI-written lyrics and sound
effects. Everything here is free and open: no accounts, no API keys, no cloud.

The server only listens on `127.0.0.1` (your own machine) by default.

## What each model does

| Feature | Model | What it does | License |
|---|---|---|---|
| Song, Extend | [ACE-Step](https://github.com/ace-step/ACE-Step) | Style prompt + lyrics → full song with vocals (up to 4 min); extends an existing song | Apache-2.0 |
| Stems | [Demucs](https://github.com/facebookresearch/demucs) (`htdemucs`) | Splits a song into vocals + instrumental, or vocals / drums / bass / other | MIT |
| Lyrics | [Ollama](https://ollama.com) + a local LLM (default `llama3.2`) | Writes two original lyric drafts with `[Verse]`/`[Chorus]` tags | Ollama: MIT. The model has its own license, e.g. Llama 3.2 Community License |
| Sound effects | [AudioLDM 2](https://huggingface.co/cvssp/audioldm2) via diffusers | Text → sound effect, 16 kHz, 1–20 s | Code: Apache-2.0. **Weights: CC BY-NC-SA 4.0 — non-commercial use only** |
| Sing in my own voice (real clone) | [Seed-VC](https://github.com/Plachtaa/seed-vc), model `seed-uvit-whisper-base` with f0 conditioning (44.1 kHz) | Re-sings a song's vocals in the voice of the user's own 1–30 s recording from the Voice studio | **GPL-3.0**, a separate optional install (see below) |

Licenses matter if you sell what you make: ACE-Step and Demucs are permissive;
the AudioLDM 2 weights forbid commercial use; check your LLM's license too.
You are responsible for how you use generated audio.

> **Honesty note:** the ACE-Step adapter was written against ACE-Step's public
> pipeline API and tested only with a fake pipeline. Its author could not run
> it on real GPU hardware. ACE-Step's API changes between versions, so the
> adapter passes only the arguments your installed version accepts. If a song
> job fails, the error text from ACE-Step is shown in the app — please report it.

## Hardware (approximate)

- **ACE-Step:** an NVIDIA GPU with roughly **8 GB+ VRAM** for practical speed
  (set `ACESTEP_CPU_OFFLOAD=1` to squeeze into less VRAM, slower). CPU works
  but is *very* slow (many minutes or more per song). Apple-silicon support
  depends on the ACE-Step version.
- **Demucs:** runs on CPU in a few minutes per song; much faster on a GPU.
- **AudioLDM 2:** GPU recommended; CPU works but takes minutes per clip.
- **Seed-VC:** a GPU is **strongly recommended** (an NVIDIA card with about
  6 GB+ VRAM). On a CPU a three-minute vocal can take a very long time.
- **Ollama with llama3.2 (3B):** runs on CPU with about **4 GB RAM**.
- **Disk:** the model weights total roughly 10–15 GB.

You can install only what you need; features whose packages are missing are
simply shown as unavailable in the app.

## Setup

You need **Python 3.10 or 3.11** (newer versions may lack PyTorch wheels) and
`git`. Run all commands from the repository root (the folder that contains
`server/`).

### 1. Create a virtual environment

macOS / Linux:

```bash
python3.11 -m venv .venv
source .venv/bin/activate
```

Windows (PowerShell):

```powershell
py -3.11 -m venv .venv
.venv\Scripts\Activate.ps1
```

### 2. Install the server and the models

NVIDIA GPU users: first install the CUDA build of PyTorch from
<https://pytorch.org/get-started/locally/> (for example
`pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu121`).

```bash
pip install -r server/requirements.txt -r server/requirements-models.txt
pip install git+https://github.com/ace-step/ACE-Step.git
```

Demucs reads WAV/FLAC directly; for MP3/M4A/AAC input install **ffmpeg**
(`brew install ffmpeg`, `sudo apt install ffmpeg`, or `winget install ffmpeg`).

### 3. Install Ollama for lyrics

Download Ollama from <https://ollama.com> and install it, then:

```bash
ollama pull llama3.2
```

Ollama runs in the background at `http://127.0.0.1:11434`.

### 4. Start the server

```bash
python -m server
```

or `uvicorn server.app:app --host 127.0.0.1 --port 8765`.

Open <http://127.0.0.1:8765/api/health> to see which features are ready.

**First runs download several GB of model weights** from Hugging Face (no
account needed) into your user cache. The first song or sound effect therefore
takes much longer than later ones.

### Optional: Seed-VC for "Sing in my own voice"

The Voice studio (`#/voice` in the app) records the user's own voice. In the
browser it can only *match* songs to that voice (range and tone). A real clone
runs here, with [Seed-VC](https://github.com/Plachtaa/seed-vc):

```bash
git clone https://github.com/Plachtaa/seed-vc.git ~/seed-vc
cd ~/seed-vc
python -m venv .venv && source .venv/bin/activate   # its own environment, Python 3.10 suggested
pip install -r requirements.txt                     # Apple silicon: requirements-mac.txt
deactivate
# then start ZECOMPOSER's server with:
SEEDVC_DIR=~/seed-vc SEEDVC_PYTHON=~/seed-vc/.venv/bin/python python -m server
```

Seed-VC downloads `seed-uvit-whisper-base` from Hugging Face the first time
it runs. **Licence: Seed-VC is GPL-3.0.** ZECOMPOSER does not include, import
or link it: the server runs Seed-VC's own `inference.py` as a separate program
(fixed argument list, no shell, a timeout), from your own copy. If you
distribute Seed-VC, the GPL applies to it.

**Consent rule:** only convert to your own voice. The app records the
reference from the microphone after the user ticks "This is my own voice",
offers no file upload for it, and sends `consent=own-voice` with every
conversion; the server refuses requests without it. Don't use this to imitate
anyone else.

### 5. Connect the app

In ZECOMPOSER open **Settings → Local AI server URL**, enter
`http://127.0.0.1:8765` and press **Test connection**. Available features light up.

If the app is opened from a site other than the defaults below, add its origin
to `ZECOMPOSER_ORIGINS`. Chrome may ask to allow the site to access devices on
your local network; allow it. Safari may block an `https://` page from calling
`http://127.0.0.1` — use Chrome/Edge/Firefox, or run the app locally.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `8765` | Where `python -m server` listens |
| `ZECOMPOSER_ORIGINS` | `http://localhost:8080,http://127.0.0.1:8080,http://localhost:5173,https://zemu-seven.vercel.app,https://th-kamran.github.io` | Web origins allowed to call the server (comma separated) |
| `ZECOMPOSER_TOKEN` | *(unset)* | If set, every `/api` call except `/api/health` needs header `X-Zecomposer-Token` |
| `ZECOMPOSER_ALLOWED_HOSTS` | `127.0.0.1,localhost,::1` | Accepted `Host` headers (blocks DNS-rebinding attacks). Add your LAN name/IP if you bind elsewhere |
| `ZECOMPOSER_OUTPUT_DIR` | system temp dir `/zecomposer-outputs` | Where job files live; deleted 1 h after a job finishes and on restart |
| `ZECOMPOSER_KEEP_MODELS` | *(unset)* | `1` keeps every model loaded; by default other models are unloaded before a job so one GPU can serve all |
| `ACESTEP_CHECKPOINT_DIR` | *(unset: auto-download)* | Folder with ACE-Step checkpoints |
| `ACESTEP_STEPS` | `60` | Diffusion steps (fewer = faster, rougher) |
| `ACESTEP_CPU_OFFLOAD` | *(unset)* | `1` to lower VRAM use |
| `DEMUCS_TIMEOUT` | `1800` | Seconds before a separation is stopped |
| `DEMUCS_MODEL` | `htdemucs` | Demucs model name |
| `AUDIOLDM_STEPS` | `100` | AudioLDM 2 inference steps |
| `SEEDVC_DIR` | *(unset: voice conversion off)* | Folder of your Seed-VC checkout (must contain `inference.py`) |
| `SEEDVC_PYTHON` | this server's Python | Python of Seed-VC's own environment |
| `SEEDVC_STEPS` | `30` | Diffusion steps, 4–100 (30–50 for singing) |
| `SEEDVC_CHECKPOINT` / `SEEDVC_CONFIG` | *(unset: auto-download)* | A Seed-VC checkpoint and its config |
| `SEEDVC_FP16` | `true` | Half precision on the GPU |
| `SEEDVC_TIMEOUT` | `1800` | Seconds before a conversion is stopped |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama address |
| `OLLAMA_MODEL` | `llama3.2` | Model used for lyrics |

Only run one server process: jobs and models live in its memory.

## API

| Method & path | Body | Answer |
|---|---|---|
| `GET /api/health` | – | `{ok, version, capabilities:{song,extend,separate,lyrics,sfx,voice}, models:{name: status}}` |
| `POST /api/song` | JSON `{prompt ≤1000, lyrics ≤6000, instrumental, duration 10–240 (90), seed}` | `202 {job_id}` |
| `POST /api/extend` | multipart `file` (≤50 MB audio), `prompt`, `lyrics`, `seconds` 10–120, `seed` | `202 {job_id}`, `501` if unsupported |
| `POST /api/separate` | multipart `file` (≤200 MB: wav/mp3/flac/ogg/m4a/aac), `stems` `"2"` or `"4"` | `202 {job_id}` → ZIP of WAV stems |
| `POST /api/lyrics` | JSON `{theme ≤500, genre ≤60, mood ≤60, language ≤40}` | `200 {versions:[str,str]}`, `503` without Ollama |
| `POST /api/sfx` | JSON `{prompt ≤300, duration 1–20 (5), seed}` | `202 {job_id}` |
| `POST /api/voice/convert` | multipart `vocal` (the song's vocals, ≤10 min) and `reference` (the user's own take, 1–30 s), both audio, ≤160 MB together; `consent` = `own-voice` (required); `pitch_shift` −12–12 (0) | `202 {job_id}` → WAV of the vocals in that voice; `503` without Seed-VC |
| `GET /api/jobs/{id}` | – | `{status: queued/running/done/error, progress 0–1, error, kind}` |
| `GET /api/jobs/{id}/result` | – | WAV or ZIP file; `409` if not done, `404` if unknown/expired |

Errors are JSON: `{"error": "readable message"}`. One worker runs jobs one at
a time; at most 20 may wait (`429` beyond). Interactive docs: `/docs`.

## Security notes

- Binds to `127.0.0.1`; CORS allows only the listed origins; the `Host` header
  must be a local name; optional shared token.
- Uploads are streamed to disk with the size limit enforced while reading,
  saved under server-chosen names (your file name is used only for its
  extension), and checked by their first bytes to really be audio.
- Demucs and Seed-VC run as subprocesses with a fixed argument list (no shell) and a timeout.
- Voice conversion needs both files in their own named fields, checks the
  reference's and the vocals' lengths, and needs the `own-voice` consent field.
- Job ids are random 128-bit hex strings; anything else is rejected.

## Running the tests

The tests use fake models, so they need no GPU or downloads:

```bash
pip install -r server/requirements.txt pytest
python -m pytest server/tests -q
```
