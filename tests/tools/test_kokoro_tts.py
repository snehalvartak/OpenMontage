"""KokoroTTS: runs in the project interpreter (or KOKORO_PYTHON) once `kokoro` is importable there."""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

from tools.audio.kokoro_tts import KokoroTTS
from tools.base_tool import ToolStatus


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    for k in ("KOKORO_PYTHON", "KOKORO_VOICE", "KOKORO_SPEED"):
        monkeypatch.delenv(k, raising=False)
    KokoroTTS._CHECKED.clear()
    yield
    KokoroTTS._CHECKED.clear()


def fake_subprocess(monkeypatch, has_kokoro=True):
    """Answer the find_spec check (in-process or probe), and write the wav for generation calls."""
    seen = {}
    real_find_spec = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, "find_spec",
                        lambda name, *a: (object() if has_kokoro else None) if name == "kokoro" else real_find_spec(name, *a))

    def run(cmd, input=None, **kw):
        if "find_spec" in cmd[-1]:
            return subprocess.CompletedProcess(cmd, 0 if has_kokoro else 1)
        seen.update(cmd=cmd, payload=json.loads(input), kw=kw)
        Path(seen["payload"]["output_path"]).write_bytes(b"RIFF")
        return subprocess.CompletedProcess(cmd, 0, stdout='warn\n{"duration": 1.5}\n', stderr="")

    monkeypatch.setattr(subprocess, "run", run)
    return seen


def test_identity_and_free():
    info = KokoroTTS().get_info()
    assert (info["name"], info["capability"], info["provider"]) == ("kokoro_tts", "tts", "kokoro")
    assert KokoroTTS().estimate_cost({"text": "x"}) == 0.0


def test_defaults_to_project_interpreter(monkeypatch):
    fake_subprocess(monkeypatch)
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: pytest.fail("status must not start a process"))
    assert KokoroTTS._python() == sys.executable
    assert KokoroTTS().get_status() == ToolStatus.AVAILABLE


def test_override_interpreter_is_probed_once(monkeypatch, tmp_path):
    py = tmp_path / "python"; py.write_text("")
    monkeypatch.setenv("KOKORO_PYTHON", str(py))
    probes = []
    monkeypatch.setattr(subprocess, "run", lambda cmd, **k: probes.append(cmd) or subprocess.CompletedProcess(cmd, 0))
    assert KokoroTTS().get_status() == ToolStatus.AVAILABLE
    assert KokoroTTS().get_status() == ToolStatus.AVAILABLE
    assert len(probes) == 1 and probes[0][0] == str(py)


def test_unavailable_when_kokoro_not_installed(monkeypatch):
    fake_subprocess(monkeypatch, has_kokoro=False)
    t = KokoroTTS()
    assert t.get_status() == ToolStatus.UNAVAILABLE
    assert not t.execute({"text": "hi"}).success


def test_unavailable_when_override_path_missing(monkeypatch, tmp_path):
    monkeypatch.setenv("KOKORO_PYTHON", str(tmp_path / "nope"))
    assert KokoroTTS().get_status() == ToolStatus.UNAVAILABLE


def test_execute_uses_override_inputs_and_utf8(monkeypatch, tmp_path):
    py = tmp_path / "python"; py.write_text("")
    monkeypatch.setenv("KOKORO_PYTHON", str(py))
    seen = fake_subprocess(monkeypatch)
    out = tmp_path / "sub" / "a.wav"
    r = KokoroTTS().execute({"text": "Héllo", "voice": "af_bella", "speed": 0.8, "output_path": str(out)})
    assert r.success and r.data["audio_duration_seconds"] == 1.5 and out.exists()
    assert seen["cmd"][0] == str(py)
    assert (seen["payload"]["voice"], seen["payload"]["speed"]) == ("af_bella", 0.8)
    assert seen["kw"]["encoding"] == "utf-8" and seen["kw"]["env"]["PYTHONIOENCODING"] == "utf-8"


def test_machine_defaults_from_env_and_neutral_fallback(monkeypatch, tmp_path):
    seen = fake_subprocess(monkeypatch)
    KokoroTTS().execute({"text": "a", "output_path": str(tmp_path / "a.wav")})
    assert (seen["payload"]["voice"], seen["payload"]["speed"]) == ("af_heart", 1.0)
    monkeypatch.setenv("KOKORO_VOICE", "af_bella")
    monkeypatch.setenv("KOKORO_SPEED", "0.82")
    KokoroTTS().execute({"text": "a", "output_path": str(tmp_path / "b.wav")})
    assert (seen["payload"]["voice"], seen["payload"]["speed"]) == ("af_bella", 0.82)
    monkeypatch.setenv("KOKORO_SPEED", "fast")  # unparsable -> neutral
    KokoroTTS().execute({"text": "a", "output_path": str(tmp_path / "c.wav")})
    assert seen["payload"]["speed"] == 1.0
