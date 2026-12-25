"""KokoroTTS: availability is gated on KOKORO_PYTHON; generation shells out to it."""
import json
import subprocess
from pathlib import Path

from tools.audio.kokoro_tts import KokoroTTS
from tools.base_tool import ToolStatus


def test_identity_and_free():
    info = KokoroTTS().get_info()
    assert (info["name"], info["capability"], info["provider"]) == ("kokoro_tts", "tts", "kokoro")
    assert KokoroTTS().estimate_cost({"text": "x"}) == 0.0


def test_unavailable_without_env(monkeypatch):
    monkeypatch.delenv("KOKORO_PYTHON", raising=False)
    t = KokoroTTS()
    assert t.get_status() == ToolStatus.UNAVAILABLE
    assert not t.execute({"text": "hi"}).success


def test_unavailable_when_path_missing(monkeypatch, tmp_path):
    monkeypatch.setenv("KOKORO_PYTHON", str(tmp_path / "nope"))
    assert KokoroTTS().get_status() == ToolStatus.UNAVAILABLE


def test_execute_shells_out_with_voice_and_speed(monkeypatch, tmp_path):
    py = tmp_path / "python"; py.write_text("")
    monkeypatch.setenv("KOKORO_PYTHON", str(py))
    out = tmp_path / "sub" / "a.wav"
    seen = {}

    def fake_run(cmd, input, **kw):
        seen["cmd"], seen["payload"] = cmd, json.loads(input)
        Path(seen["payload"]["output_path"]).write_bytes(b"RIFF")
        return subprocess.CompletedProcess(cmd, 0, stdout='warn\n{"duration": 1.5}\n', stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    r = KokoroTTS().execute({"text": "Hello", "voice": "af_bella", "speed": 0.8, "output_path": str(out)})
    assert r.success and r.data["audio_duration_seconds"] == 1.5
    assert seen["cmd"][0] == str(py)
    assert seen["payload"]["voice"] == "af_bella" and seen["payload"]["speed"] == 0.8
    assert out.exists()
