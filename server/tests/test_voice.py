"""Voice studio: /api/voice/convert and the Seed-VC adapter, with the model
mocked (no torch, no Seed-VC, no GPU)."""

from __future__ import annotations

from pathlib import Path

import pytest

from server.adapters.seedvc import SeedVCAdapter, build_command
from server.audio_util import tiny_wav_bytes
from server.jobs import JobContext, JobError, JobResult
from server.tests.test_api import ALLOWED, Missing, fakes, make_client, wait_status  # noqa: F401 (fixture)

VOCAL = tiny_wav_bytes(3.0)
TAKE = tiny_wav_bytes(12.0)
CONVERTED = tiny_wav_bytes(3.0, 16000)


class FakeVoice:
    name = "fake-seedvc"

    def __init__(self):
        self.calls = []

    def status(self):
        return True, "ready"

    def warmup(self):
        pass

    def release(self):
        pass

    def convert(self, vocal, reference, params, ctx):
        assert vocal.parent == ctx.job_dir and reference.parent == ctx.job_dir
        assert vocal.read_bytes() == VOCAL and reference.read_bytes() == TAKE
        self.calls.append({**params, "vocal": vocal.name, "reference": reference.name})
        ctx.progress(0.5)
        out = ctx.job_dir / "cloned-vocals.wav"
        out.write_bytes(CONVERTED)
        return JobResult(out, "audio/wav", "zecomposer-cloned-vocals.wav")


def form(vocal=VOCAL, reference=TAKE, vname="vocals.wav", rname="take.wav", **fields):
    files = []
    if vocal is not None:
        files.append(("vocal", (vname, vocal, "audio/wav")))
    if reference is not None:
        files.append(("reference", (rname, reference, "audio/wav")))
    data = {"consent": "own-voice", **{k: str(v) for k, v in fields.items()}}
    data = {k: v for k, v in data.items() if v != "__omit__"}
    return {"files": files, "data": data}


def test_health_reports_voice_capability(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    body = c.get("/api/health").json()
    assert body["capabilities"]["voice"] is True
    assert body["models"]["fake-seedvc"] == "ready"


def test_voice_missing_model_is_503(make_client):
    c = make_client(fakes(voice=Missing("seed-vc")))
    r = c.post("/api/voice/convert", **form())
    assert r.status_code == 503 and "Seed-VC" in r.json()["error"]


def test_voice_convert_lifecycle(make_client):
    fake = FakeVoice()
    c = make_client(fakes(voice=fake))
    r = c.post("/api/voice/convert", **form(pitch_shift=-2))
    assert r.status_code == 202, r.text
    job = r.json()["job_id"]
    assert wait_status(c, job)["status"] == "done"
    res = c.get(f"/api/jobs/{job}/result")
    assert res.status_code == 200 and res.content == CONVERTED
    assert res.headers["content-type"].startswith("audio/wav")
    # Server-chosen file names only, never the client's.
    assert fake.calls == [{"consent": "own-voice", "pitch_shift": -2, "vocal": "vocal.wav", "reference": "reference.wav"}]


def test_voice_needs_consent(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    r = c.post("/api/voice/convert", **form(consent="__omit__"))
    assert r.status_code == 422
    r = c.post("/api/voice/convert", **form(consent="someone-else"))
    assert r.status_code == 422


@pytest.mark.parametrize("shift", ["13", "-13", "abc", "1.5"])
def test_voice_bad_pitch_shift(make_client, shift):
    c = make_client(fakes(voice=FakeVoice()))
    assert c.post("/api/voice/convert", **form(pitch_shift=shift)).status_code == 422


def test_voice_needs_both_files(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    r = c.post("/api/voice/convert", **form(reference=None))
    assert r.status_code == 400 and "reference" in r.json()["error"]
    r = c.post("/api/voice/convert", **form(vocal=None))
    assert r.status_code == 400 and "vocal" in r.json()["error"]


def test_voice_rejects_extra_or_duplicate_files(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    f = form()
    f["files"].append(("file", ("x.wav", VOCAL, "audio/wav")))
    assert c.post("/api/voice/convert", **f).status_code == 400
    f = form()
    f["files"].append(("reference", ("again.wav", TAKE, "audio/wav")))
    r = c.post("/api/voice/convert", **f)
    assert r.status_code == 400 and "exactly one" in r.json()["error"]


def test_voice_rejects_non_audio_and_bad_names(make_client, tmp_path):
    c = make_client(fakes(voice=FakeVoice()))
    r = c.post("/api/voice/convert", **form(reference=b"<script>alert(1)</script>" * 10, rname="take.wav"))
    assert r.status_code == 415 and "reference" in r.json()["error"]
    r = c.post("/api/voice/convert", **form(vname="../../evil.exe"))
    assert r.status_code == 415
    r = c.post("/api/voice/convert", **form(vname="../../../tmp/evil.wav"))
    assert r.status_code == 202  # the name is only read for its extension
    assert not (tmp_path / "evil.wav").exists() and not Path("/tmp/evil.wav").exists()


def test_voice_reference_length_limits(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    r = c.post("/api/voice/convert", **form(reference=tiny_wav_bytes(0.4)))
    assert r.status_code == 422 and "1 to 30 seconds" in r.json()["error"]
    r = c.post("/api/voice/convert", **form(reference=tiny_wav_bytes(40.0, 4000)))
    assert r.status_code == 422


def test_voice_vocal_length_limit(make_client):
    c = make_client(fakes(voice=FakeVoice()), max_voice_seconds=2.0)
    r = c.post("/api/voice/convert", **form())
    assert r.status_code == 422 and "10 minutes" in r.json()["error"]


def test_voice_oversize_rejected(make_client, tmp_path):
    c = make_client(fakes(voice=FakeVoice()), max_voice_bytes=50_000)
    r = c.post("/api/voice/convert", **form(vocal=tiny_wav_bytes(6.0)))
    assert r.status_code == 413
    # Nothing is left behind for a rejected upload.
    out = tmp_path / "out"
    assert not any(p.name.startswith("job-") for p in out.iterdir()) if out.exists() else True


def test_voice_token_required(make_client):
    c = make_client(fakes(voice=FakeVoice()), token="s3cret")
    assert c.post("/api/voice/convert", **form()).status_code == 401
    r = c.post("/api/voice/convert", headers={"X-Zecomposer-Token": "s3cret"}, **form())
    assert r.status_code == 202


def test_voice_cors_for_allowed_origin_only(make_client):
    c = make_client(fakes(voice=FakeVoice()))
    r = c.options("/api/voice/convert", headers={"Origin": ALLOWED, "Access-Control-Request-Method": "POST"})
    assert r.headers.get("access-control-allow-origin") == ALLOWED
    r = c.options("/api/voice/convert", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in r.headers


# ---- the adapter, with Seed-VC's inference.py mocked ----
def _ctx(tmp_path, progress=None):
    d = tmp_path / "job-0123456789abcdef0123456789abcdef"
    d.mkdir(exist_ok=True)
    return JobContext("0123456789abcdef0123456789abcdef", d, progress or (lambda v: None))


def _install(tmp_path):
    root = tmp_path / "seed-vc"
    root.mkdir()
    (root / "inference.py").write_text("# stand-in\n")
    return root


def test_seedvc_not_installed_without_dir(monkeypatch):
    monkeypatch.delenv("SEEDVC_DIR", raising=False)
    ok, msg = SeedVCAdapter(check_imports=False).status()
    assert ok is False and "SEEDVC_DIR" in msg


def test_seedvc_dir_without_inference(tmp_path):
    ok, msg = SeedVCAdapter(root=str(tmp_path), check_imports=False).status()
    assert ok is False and "inference.py" in msg


def test_seedvc_runs_inference_with_singing_settings(tmp_path):
    root = _install(tmp_path)
    seen = {}

    def runner(cmd, cwd, timeout, on_output):
        seen.update(cmd=cmd, cwd=cwd, timeout=timeout)
        out = Path(cmd[cmd.index("--output") + 1])
        (out / "vc_source_target_1.0_30_0.7.wav").write_bytes(CONVERTED)
        on_output(b"\r 50%|#####     | 15/30")
        return 0, ""

    progress = []
    ad = SeedVCAdapter(timeout=77, runner=runner, root=str(root), check_imports=False)
    assert ad.status() == (True, "installed (not yet verified)")
    ctx = _ctx(tmp_path, progress.append)
    vocal, ref = ctx.job_dir / "vocal.wav", ctx.job_dir / "reference.wav"
    vocal.write_bytes(VOCAL)
    ref.write_bytes(TAKE)
    res = ad.convert(vocal, ref, {"pitch_shift": 0}, ctx)
    assert res.path.read_bytes() == CONVERTED and res.path.parent == ctx.job_dir
    cmd = seen["cmd"]
    assert seen["cwd"] == root and seen["timeout"] == 77
    assert cmd[1] == "inference.py" and cmd[cmd.index("--f0-condition") + 1] == "True"
    assert cmd[cmd.index("--auto-f0-adjust") + 1] == "False"
    assert Path(cmd[cmd.index("--source") + 1]).name == "source.wav"
    assert Path(cmd[cmd.index("--target") + 1]).name == "target.wav"
    assert any(abs(p - 0.5) < 0.01 for p in progress)


def test_seedvc_failure_reports_tail(tmp_path):
    root = _install(tmp_path)
    ad = SeedVCAdapter(runner=lambda c, d, t, o: (1, "loading\nCUDA out of memory"), root=str(root), check_imports=False)
    ctx = _ctx(tmp_path)
    (ctx.job_dir / "vocal.wav").write_bytes(VOCAL)
    (ctx.job_dir / "reference.wav").write_bytes(TAKE)
    with pytest.raises(JobError, match="CUDA out of memory"):
        ad.convert(ctx.job_dir / "vocal.wav", ctx.job_dir / "reference.wav", {}, ctx)


def test_seedvc_no_output_is_an_error(tmp_path):
    root = _install(tmp_path)
    ad = SeedVCAdapter(runner=lambda c, d, t, o: (0, ""), root=str(root), check_imports=False)
    ctx = _ctx(tmp_path)
    (ctx.job_dir / "vocal.wav").write_bytes(VOCAL)
    (ctx.job_dir / "reference.wav").write_bytes(TAKE)
    with pytest.raises(JobError, match="did not write"):
        ad.convert(ctx.job_dir / "vocal.wav", ctx.job_dir / "reference.wav", {}, ctx)


def test_seedvc_command_has_no_shell_and_optional_checkpoint():
    cmd = build_command("/usr/bin/python3", Path("/j/s.wav"), Path("/j/t.wav"), Path("/j/out"), steps=40, semitones=-3,
                        fp16=False, checkpoint="/m/ck.pth", config="/m/c.yml")
    assert cmd[0] == "/usr/bin/python3" and ";" not in " ".join(cmd)
    assert cmd[cmd.index("--diffusion-steps") + 1] == "40" and cmd[cmd.index("--semi-tone-shift") + 1] == "-3"
    assert cmd[cmd.index("--fp16") + 1] == "False"
    assert cmd[cmd.index("--checkpoint") + 1] == "/m/ck.pth" and cmd[cmd.index("--config") + 1] == "/m/c.yml"
