"""Reads and writes projects/_youtube/channel.json: channel ID, report job, video links."""

from __future__ import annotations

import json
import os
from typing import Any

from lib.paths import PROJECTS_DIR

DATA_DIR = PROJECTS_DIR / "_youtube"


def load() -> dict[str, Any]:
    path = DATA_DIR / "channel.json"
    if not path.exists():
        return {"links": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def save(data: dict[str, Any]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    temporary = DATA_DIR / "channel.json.tmp"
    try:
        temporary.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(temporary, DATA_DIR / "channel.json")
    finally:
        temporary.unlink(missing_ok=True)  # gone after a good replace; never left by a failed one
