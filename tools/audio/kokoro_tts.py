"""Kokoro local text-to-speech provider tool.

Kokoro (hexgrad/Kokoro-82M) is a small, high-quality, free local voice. It needs
torch, so it is run in its own interpreter: set KOKORO_PYTHON to a Python that
can `import kokoro` (e.g. a dedicated venv) and this tool shells out to it.
"""

from __future__ import annotations

import json
import os
import subprocess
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

    dependencies = []  # availability is decided by get_status() (KOKORO_PYTHON must run `import kokoro`)
    install_instructions = (
        "Install Kokoro in its own venv and point KOKORO_PYTHON at it:\n"
        "  python3 -m venv kokoro-venv && kokoro-venv/bin/pip install kokoro soundfile\n"
        "  export KOKORO_PYTHON=/abs/path/to/kokoro-venv/bin/python   # or set it in .env"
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
        "warm, friendly free narration (kids/educational explainers)",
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
            "voice": {"type": "string", "default": "af_heart", "description": "Kokoro voice id, e.g. af_heart, af_bella, am_adam"},
            "speed": {"type": "number", "default": 0.9, "description": "0.8 is gentle and clear for kids; 1.0 is neutral"},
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

    @staticmethod
    def _python() -> str | None:
        path = os.environ.get("KOKORO_PYTHON", "").strip()
        return path if path and Path(path).is_file() else None

    def get_status(self) -> ToolStatus:
        return ToolStatus.AVAILABLE if self._python() else ToolStatus.UNAVAILABLE

    def estimate_cost(self, inputs: dict[str, Any]) -> float:
        return 0.0

    def execute(self, inputs: dict[str, Any]) -> ToolResult:
        py = self._python()
        if not py:
            return ToolResult(success=False, error="Kokoro TTS not available. " + self.install_instructions)

        start = time.time()
        output_path = Path(inputs.get("output_path", "tts_output.wav"))
        output_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "text": inputs["text"],
            "voice": inputs.get("voice", "af_heart"),
            "speed": inputs.get("speed", 0.9),
            "lang_code": inputs.get("lang_code", "a"),
            "output_path": str(output_path),
        }
        try:
            proc = subprocess.run(
                [py, "-c", _WORKER], input=json.dumps(payload), capture_output=True, text=True, timeout=600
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
