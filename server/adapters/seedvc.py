"""Seed-VC (GPL-3.0): singing voice conversion for the Voice studio.

The browser renders a song's vocals with the built-in singer, already moved
into the user's range, and sends that stem together with the user's own
recorded take (1-30 s). Seed-VC (https://github.com/Plachtaa/seed-vc, model
``seed-uvit-whisper-base`` with f0 conditioning, 44.1 kHz) re-sings the stem
in the voice of the take.

Seed-VC is an OPTIONAL, SEPARATE install. This adapter never imports it: it
runs Seed-VC's own ``inference.py`` in a subprocess (never through a shell),
from the folder given in ``SEEDVC_DIR``, with the Python given in
``SEEDVC_PYTHON`` (default: this server's Python). Seed-VC is licensed under
the GPL-3.0; ZECOMPOSER's own code does not include or link it. A GPU is
strongly recommended: on a CPU a three-minute vocal can take a very long
time.

Environment:
  SEEDVC_DIR         folder of a Seed-VC checkout (required to enable it)
  SEEDVC_PYTHON      Python interpreter with Seed-VC's requirements
  SEEDVC_STEPS       diffusion steps, 4-100 (default 30; 30-50 for singing)
  SEEDVC_CHECKPOINT  optional checkpoint file (default: Seed-VC downloads
                     seed-uvit-whisper-base itself on first use)
  SEEDVC_CONFIG      optional config file for that checkpoint
  SEEDVC_FP16        "true" (default) or "false"
  SEEDVC_TIMEOUT     seconds before a conversion is stopped (default 1800)
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Callable, Optional

from ..audio_util import convert_to_wav
from ..jobs import JobContext, JobError, JobResult
from .base import AdapterUnavailable, ImportProbe

_PCT = re.compile(rb"(\d{1,3})%\|")
REQUIRED_IMPORTS = "import torch, librosa, yaml"

# runner(cmd, cwd, timeout, on_output) -> (returncode, tail_of_output)
Runner = Callable[[list[str], Path, int, Callable[[bytes], None]], tuple[int, str]]


def subprocess_runner(cmd: list[str], cwd: Path, timeout: int, on_output: Callable[[bytes], None]) -> tuple[int, str]:
    proc = subprocess.Popen(  # noqa: S603 - fixed argv list, no shell
        cmd,
        cwd=str(cwd),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        shell=False,
    )
    tail = bytearray()

    def pump() -> None:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, "read1") else proc.stdout.read(4096)
            if not chunk:
                break
            tail.extend(chunk)
            del tail[:-4000]
            on_output(chunk)

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    try:
        code = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        raise JobError(f"Voice conversion took longer than {timeout} s and was stopped.")
    reader.join(timeout=5)
    return code, tail.decode("utf-8", "replace")


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(os.environ.get(name, "").strip() or default)))
    except ValueError:
        return default


def build_command(
    python: str,
    source: Path,
    target: Path,
    outdir: Path,
    *,
    steps: int = 30,
    semitones: int = 0,
    fp16: bool = True,
    checkpoint: Optional[str] = None,
    config: Optional[str] = None,
) -> list[str]:
    cmd = [
        python, "inference.py",
        "--source", str(source),
        "--target", str(target),
        "--output", str(outdir),
        "--diffusion-steps", str(int(steps)),
        "--length-adjust", "1.0",
        "--inference-cfg-rate", "0.7",
        "--f0-condition", "True",  # singing voice conversion
        "--auto-f0-adjust", "False",  # the melody is already in the user's range
        "--semi-tone-shift", str(int(semitones)),
        "--fp16", "True" if fp16 else "False",
    ]
    if checkpoint:
        cmd += ["--checkpoint", checkpoint]
    if config:
        cmd += ["--config", config]
    return cmd


class SeedVCAdapter:
    name = "seed-vc"

    def __init__(self, timeout: int = 1800, runner: Optional[Runner] = None, root: Optional[str] = None,
                 python: Optional[str] = None, check_imports: bool = True):
        self.timeout = timeout
        self.runner = runner or subprocess_runner
        raw = root if root is not None else os.environ.get("SEEDVC_DIR", "")
        self.root = Path(raw).expanduser() if raw.strip() else None
        self.python = python or os.environ.get("SEEDVC_PYTHON", "").strip() or sys.executable
        self.steps = _env_int("SEEDVC_STEPS", 30, 4, 100)
        self.fp16 = os.environ.get("SEEDVC_FP16", "true").strip().lower() not in ("0", "false", "no")
        self.checkpoint = os.environ.get("SEEDVC_CHECKPOINT", "").strip() or None
        self.config = os.environ.get("SEEDVC_CONFIG", "").strip() or None
        if check_imports:
            self.probe = ImportProbe([], self._check_install)
        else:  # tests
            self.probe = ImportProbe([], lambda: None)

    def _check_install(self) -> None:
        # Seed-VC's packages live in its own environment, so check them there.
        assert self.root is not None
        r = subprocess.run(  # noqa: S603 - fixed argv list, no shell
            [self.python, "-c", REQUIRED_IMPORTS], cwd=str(self.root), capture_output=True, timeout=180, shell=False,
        )
        if r.returncode != 0:
            last = (r.stderr or r.stdout or b"").decode("utf-8", "replace").strip().splitlines()[-1:]
            raise RuntimeError("Seed-VC's Python cannot import its packages" + (f": {last[0][:200]}" if last else ""))

    def _layout_problem(self) -> Optional[str]:
        if self.root is None:
            return "not installed (set SEEDVC_DIR to a Seed-VC folder; see server/README.md)"
        if not (self.root / "inference.py").is_file():
            return f"SEEDVC_DIR has no inference.py ({str(self.root)[:120]})"
        if not Path(self.python).exists() and shutil.which(self.python) is None:
            return "SEEDVC_PYTHON was not found"
        return None

    def warmup(self) -> None:
        if self._layout_problem() is None:
            self.probe.start()

    def status(self) -> tuple[bool, str]:
        problem = self._layout_problem()
        if problem:
            return False, problem
        return self.probe.status()

    def release(self) -> None:  # runs in a subprocess; nothing to free
        pass

    def convert(self, vocal: Path, reference: Path, params: dict, ctx: JobContext) -> JobResult:
        ok, status = self.status()
        if not ok:
            raise AdapterUnavailable("Seed-VC is not available: " + status + ".")
        assert self.root is not None
        semitones = int(params.get("pitch_shift") or 0)
        if not -12 <= semitones <= 12:
            raise JobError("pitch_shift must be from -12 to 12.")
        ctx.progress(0.02)
        try:
            src = convert_to_wav(vocal, ctx.job_dir / "source.wav")
            ref = convert_to_wav(reference, ctx.job_dir / "target.wav")
        except RuntimeError as e:
            raise JobError(str(e)[:300])
        outdir = ctx.job_dir / "converted"
        outdir.mkdir(exist_ok=True)
        cmd = build_command(
            self.python, src.resolve(), ref.resolve(), outdir.resolve(),
            steps=self.steps, semitones=semitones, fp16=self.fp16, checkpoint=self.checkpoint, config=self.config,
        )
        ctx.progress(0.05)

        def on_output(chunk: bytes) -> None:
            found = _PCT.findall(chunk)
            if found:
                ctx.progress(0.05 + 0.9 * min(100, int(found[-1])) / 100.0)

        code, tail = self.runner(cmd, self.root, self.timeout, on_output)
        if code != 0:
            last = [ln for ln in tail.replace("\r", "\n").splitlines() if ln.strip()][-3:]
            raise JobError("Seed-VC failed: " + (" | ".join(last)[:600] or f"exit code {code}"))
        wavs = [f for f in outdir.rglob("*.wav") if f.is_file() and not f.is_symlink()]
        if not wavs:
            raise JobError("Seed-VC did not write a result.")
        newest = max(wavs, key=lambda f: f.stat().st_mtime)
        final = ctx.job_dir / "cloned-vocals.wav"
        newest.replace(final)
        ctx.progress(0.98)
        return JobResult(path=final, media_type="audio/wav", filename=f"zecomposer-cloned-vocals-{ctx.job_id[:8]}.wav")
