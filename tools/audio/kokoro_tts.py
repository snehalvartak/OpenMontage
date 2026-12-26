"""Kokoro local text-to-speech provider tool.

Kokoro (hexgrad/Kokoro-82M) is a small, high-quality, free local voice.
Install it with `make install-kokoro` (adds kokoro + torch to the project venv).
Generation runs in a child Python so torch is never imported into the agent
process: the project interpreter by default, or KOKORO_PYTHON if set (e.g. a
separate venv that already has Kokoro). KOKORO_VOICE / KOKORO_SPEED set this
machine's defaults; explicit inputs always win.
The first run downloads the model and voices from Hugging Face; after that it
works offline.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from tools.base_tool import (
    BaseTool,
    Determinism,
    ExecutionMode,
    ResourceProfile,
    RetryPolicy,
    ToolResult,
    ToolRuntime,
    ToolStability,
    ToolStatus,
    ToolTier,
)

_WORKER = """
import json, sys, numpy as np, soundfile as sf
from kokoro import KPipeline
a = json.loads(sys.stdin.read())
p = KPipeline(lang_code=a["lang_code"], repo_id="hexgrad/Kokoro-82M")
audio = np.concatenate([np.asarray(r.audio) for r in p(a["text"], voice=a["voice"], speed=a["speed"])])
sf.write(a["output_path"], audio, 24000)
print(json.dumps({"duration": len(audio) / 24000}))
"""


class KokoroTTS(BaseTool):
    name = "kokoro_tts"
    version = "0.1.0"
    tier = ToolTier.VOICE
    capability = "tts"
    provider = "kokoro"
    stability = ToolStability.EXPERIMENTAL
    execution_mode = ExecutionMode.SYNC
    determinism = Determinism.DETERMINISTIC
    runtime = ToolRuntime.LOCAL

    dependencies = []  # availability is decided by get_status(): the chosen Python must find `kokoro`
    install_instructions = (
        "Install Kokoro (pulls torch, a few hundred MB):\n"
        "  make install-kokoro        # or: pip install kokoro soundfile\n"
        "Optional: KOKORO_PYTHON=/abs/path/to/python to use another interpreter that has Kokoro."
    )
    agent_skills = ["text-to-speech"]

    capabilities = ["text_to_speech", "offline_generation"]
    supports = {
        "voice_cloning": False,
        "multilingual": True,
        "offline": True,
        "native_audio": True,
    }
    best_for = [
        "warm, natural free narration",
        "offline or privacy-sensitive workflows",
        "high volume narration with no per-character cost",
    ]
    not_good_for = [
        "voice cloning",
        "fine-grained emotional control",
    ]

    input_schema = {
        "type": "object",
        "required": ["text"],
        "properties": {
            "text": {"type": "string"},
            "voice": {"type": "string", "default": "af_heart", "description": "Kokoro voice id, e.g. af_heart, af_bella, am_adam (default: KOKORO_VOICE, else af_heart)"},
            "speed": {"type": "number", "default": 1.0, "description": "1.0 is neutral; lower is slower (default: KOKORO_SPEED, else 1.0)"},
            "lang_code": {"type": "string", "default": "a", "description": "a=American English, b=British English"},
            "output_path": {"type": "string"},
        },
    }

    resource_profile = ResourceProfile(
        cpu_cores=2, ram_mb=2048, vram_mb=0, disk_mb=500, network_required=False
    )
    retry_policy = RetryPolicy(max_retries=1, retryable_errors=[])
    idempotency_key_fields = ["text", "voice", "speed", "lang_code"]
    side_effects = ["writes audio file to output_path"]
    user_visible_verification = ["Listen to generated audio for pronunciation of key words"]

    _CHECKED: dict[str, bool] = {}  # interpreter -> has kokoro (one probe per process)

    @staticmethod
    def _python() -> str | None:
        """KOKORO_PYTHON if set (must exist), else this interpreter."""
        path = os.environ.get("KOKORO_PYTHON", "").strip()
        if not path:
            return sys.executable
        return path if Path(path).is_file() else None

    @classmethod
    def _has_kokoro(cls, py: str) -> bool:
        if py == sys.executable:
            # Same interpreter: find_spec locates the package without importing it (no torch load,
            # no subprocess), like piper_tts's shutil.which check.
            return importlib.util.find_spec("kokoro") is not None
        if py not in cls._CHECKED:
            try:
                probe = subprocess.run(
                    [py, "-c", "import importlib.util, sys; sys.exit(importlib.util.find_spec('kokoro') is None)"],
                    capture_output=True, timeout=60,
                )
                cls._CHECKED[py] = probe.returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                cls._CHECKED[py] = False
        return cls._CHECKED[py]

    @staticmethod
    def _defaults() -> tuple[str, float]:
        voice = os.environ.get("KOKORO_VOICE", "").strip() or "af_heart"
        try:
            speed = float(os.environ.get("KOKORO_SPEED", "").strip() or 1.0)
        except ValueError:
            speed = 1.0
        return voice, speed

    def get_status(self) -> ToolStatus:
        py = self._python()
        return ToolStatus.AVAILABLE if py and self._has_kokoro(py) else ToolStatus.UNAVAILABLE

    def estimate_cost(self, inputs: dict[str, Any]) -> float:
        return 0.0

    def execute(self, inputs: dict[str, Any]) -> ToolResult:
        py = self._python()
        if not py or not self._has_kokoro(py):
            return ToolResult(success=False, error="Kokoro TTS not available. " + self.install_instructions)

        start = time.time()
        output_path = Path(inputs.get("output_path", "tts_output.wav"))
        output_path.parent.mkdir(parents=True, exist_ok=True)
        voice, speed = self._defaults()
        payload = {
            "text": inputs["text"],
            "voice": inputs.get("voice") or voice,
            "speed": inputs.get("speed") or speed,
            "lang_code": inputs.get("lang_code", "a"),
            "output_path": str(output_path),
        }
        try:
            proc = subprocess.run(
                [py, "-c", _WORKER],
                input=json.dumps(payload),
                capture_output=True,
                text=True,
                # Both sides UTF-8 (as piper_tts): the Windows default codepage breaks accented text.
                encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                timeout=600,
            )
        except Exception as exc:
            return ToolResult(success=False, error=f"Kokoro generation failed: {exc}")
        if proc.returncode != 0:
            return ToolResult(success=False, error=f"Kokoro failed (exit {proc.returncode}): {proc.stderr[-500:]}")
        if not output_path.exists():
            return ToolResult(success=False, error=f"Kokoro output file missing: {output_path}")

        try:
            duration = json.loads(proc.stdout.strip().splitlines()[-1])["duration"]
        except Exception:
            duration = None

        return ToolResult(
            success=True,
            data={
                "provider": self.provider,
                "model": "Kokoro-82M",
                "voice": payload["voice"],
                "speed": payload["speed"],
                "text_length": len(inputs["text"]),
                "audio_duration_seconds": duration,
                "output": str(output_path),
                "format": "wav",
            },
            artifacts=[str(output_path)],
            model="Kokoro-82M",
            duration_seconds=round(time.time() - start, 2),
        )
