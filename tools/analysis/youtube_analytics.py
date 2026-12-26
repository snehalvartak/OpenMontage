"""YouTube analytics for your channel.

`link` connects the channel's videos to OpenMontage projects. Without `links`
it only proposes matches; with `links` it saves the ones the user confirmed.
Sign in first: .venv/bin/python -m tools._youtube.cli login read
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Any

from lib.paths import PROJECTS_DIR
from tools._youtube import auth, store
from tools._youtube.client import YouTubeAPIError
from tools.base_tool import (
    BaseTool,
    Determinism,
    ResourceProfile,
    ToolResult,
    ToolRuntime,
    ToolStability,
    ToolStatus,
    ToolTier,
)

_SAME_LENGTH = 1.0  # seconds; YouTube shows lengths rounded to a whole second



def video_seconds(path: Path) -> float | None:
    """Length via ffprobe, or None when it can't be read. Own copy: no tie to another tool's private helper."""
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
            capture_output=True, text=True, timeout=30,
        ).stdout.strip()
        seconds = float(out)
        return seconds if seconds > 0 else None
    except (ValueError, OSError, subprocess.SubprocessError):
        return None


def episode_id(text: str) -> tuple[int | None, int] | None:
    """(season, episode) from "S01E03", "Season 2 Episode 1", "Season 2, Ep. 1", "S2 Ep 1";
    (None, episode) from "Ep 3" / "Episode 3"; else None."""
    match = re.search(
        r"(?i)\b(?:s|season)\s*0*(\d+)\s*[,:|\-–—]?\s*(?:e|ep|episode)\.?\s*0*(\d+)\b", text
    )
    if match:
        return int(match.group(1)), int(match.group(2))
    match = re.search(r"(?i)\bep(?:isode)?\.?\s*0*(\d+)\b", text)
    return (None, int(match.group(1))) if match else None


def _same_episode(a: tuple[int | None, int], b: tuple[int | None, int] | None) -> bool:
    """Same episode number, and the same season whenever both name one."""
    return b is not None and a[1] == b[1] and (a[0] is None or b[0] is None or a[0] == b[0])


def propose(videos: list[dict[str, Any]], projects: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Suggest a project per video. A match needs the episode number and the length."""
    proposals = []
    for video in videos:
        episode = episode_id(video["title"])
        same_episode = [p for p in projects if episode is None or _same_episode(episode, episode_id(p["id"]))]
        fits = sorted(
            p["id"]
            for p in same_episode
            if any(abs(d - video["duration_seconds"]) <= _SAME_LENGTH for d in p["durations"])
        )
        if not fits and episode is not None:
            candidates = sorted(p["id"] for p in same_episode)
        else:
            candidates = fits
        proposals.append({
            "video_id": video["id"],
            "title": video["title"],
            "duration_seconds": video["duration_seconds"],
            "match": fits[0] if len(fits) == 1 and episode is not None else None,
            "candidates": candidates,
        })
    return proposals


def _prefix() -> str:
    """Only projects whose ID starts with this belong to the channel. Blank means all."""
    return os.environ.get("YOUTUBE_PROJECT_PREFIX", "").strip()


def _project_ids() -> list[str]:
    prefix = _prefix()
    return sorted(
        p.name for p in PROJECTS_DIR.glob(f"{prefix}*")
        if p.is_dir() and p.name != f"{prefix}series" and not p.name.startswith(("_", "."))  # as Backlot
    )


def _projects() -> list[dict[str, Any]]:
    projects = []
    for project_id in _project_ids():
        renders = PROJECTS_DIR / project_id / "renders"
        lengths = [video_seconds(f) for f in (*renders.glob("*.mp4"), *renders.glob("publish/*.mp4"))]
        projects.append({"id": project_id, "durations": [s for s in lengths if s]})
    return projects


def _link_problem(video_id: str, project_id: Any, on_channel: set[str], projects: list[str]) -> str | None:
    if video_id not in on_channel:
        return f"{video_id} is not on the channel"
    if project_id is None:  # confirmed: not made in OpenMontage
        return None
    if not str(project_id).startswith(_prefix()):
        return f"{project_id}: only {_prefix()}... projects belong to this channel"
    if project_id not in projects:
        return f"Project {project_id} doesn't exist"
    return None


class YouTubeAnalytics(BaseTool):
    name = "youtube_analytics"
    version = "0.1.0"
    tier = ToolTier.ANALYZE
    capability = "analysis"
    provider = "youtube"
    stability = ToolStability.EXPERIMENTAL
    determinism = Determinism.STOCHASTIC
    runtime = ToolRuntime.API

    dependencies = ["python:google_auth_oauthlib", "cmd:ffprobe"]
    install_instructions = (
        ".venv/bin/python -m pip install -r requirements-youtube.txt, then sign in: "
        ".venv/bin/python -m tools._youtube.cli login read"
    )
    capabilities = ["link_youtube_videos"]
    best_for = ["connecting videos on your YouTube channel to their projects"]
    not_good_for = ["uploading", "channels you don't own"]
    input_schema = {
        "type": "object",
        "required": ["operation"],
        "properties": {
            "operation": {"type": "string", "enum": ["link"]},
            "links": {
                "type": "object",
                "description": "Links the user confirmed: video ID to project ID, or null if the "
                               "video wasn't made in OpenMontage. Leave out to get proposals.",
                "additionalProperties": {"type": ["string", "null"]},
            },
        },
    }
    resource_profile = ResourceProfile(network_required=True)
    side_effects = ["writes projects/_youtube/channel.json"]

    def get_status(self) -> ToolStatus:
        return super().get_status() if auth.has_token() else ToolStatus.UNAVAILABLE

    def execute(self, inputs: dict[str, Any]) -> ToolResult:
        if inputs.get("operation") != "link":
            return ToolResult(success=False, error="Unknown operation. Available: link")
        try:
            return self._link(inputs.get("links") or {})
        except (auth.YouTubeAuthError, YouTubeAPIError) as error:
            return ToolResult(success=False, error=str(error))

    def _link(self, links: dict[str, str | None]) -> ToolResult:
        videos = auth.client().uploads()
        data = store.load()
        if links:
            on_channel, projects = {v["id"] for v in videos}, _project_ids()
            problems = [
                problem for video_id, project_id in links.items()
                if (problem := _link_problem(video_id, project_id, on_channel, projects))
            ]
            if problems:
                return ToolResult(success=False, error="Nothing saved. " + "; ".join(problems))
            data["links"] = {**data["links"], **links}
            store.save(data)
        unlinked = [v for v in videos if v["id"] not in data["links"]]
        return ToolResult(success=True, data={
            "proposed": propose(unlinked, _projects()) if unlinked else [],
            "linked": data["links"],
        })
