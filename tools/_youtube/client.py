"""The only module that talks to Google. Takes any requests-style session."""

from __future__ import annotations

import re
import time
from typing import Any, Callable

import requests
from google.auth.exceptions import RefreshError, TransportError

DATA_API = "https://www.googleapis.com/youtube/v3/"
REPORTING_JOBS = "https://youtubereporting.googleapis.com/v1/jobs"
ANALYTICS_REPORTS = "https://youtubeanalytics.googleapis.com/v2/reports"
REACH_REPORT = "channel_reach_basic_a1"

_API_NAMES = {
    "www.googleapis.com/youtube/": "YouTube Data API v3",
    "youtubereporting.googleapis.com": "YouTube Reporting API",
    "youtubeanalytics.googleapis.com": "YouTube Analytics API",
}
_WAITS = (1, 2, 4, 8)  # seconds between the five tries
_RETRY_STATUS = {429, 500, 502, 503, 504}
_TIMEOUT = 60


class YouTubeAPIError(Exception):
    """A failed YouTube request, in words the user can act on."""

    def __init__(self, message: str, reason: str = "", http_status: int | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.http_status = http_status


def parse_duration(text: str) -> int:
    """ISO 8601 length ('PT5M33S') in seconds."""
    match = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?", text)
    if not match:
        raise ValueError(f"Not a YouTube duration: {text!r}")
    days, hours, minutes, seconds = (int(part or 0) for part in match.groups())
    return ((days * 24 + hours) * 60 + minutes) * 60 + seconds


def _error_from(response: Any, url: str) -> YouTubeAPIError:
    status = response.status_code
    try:
        error = response.json().get("error") or {}
    except (ValueError, AttributeError):
        error = {}
    if not isinstance(error, dict):
        error = {"message": str(error)}
    items = [*(error.get("errors") or []), *(error.get("details") or [])]
    reason = next((item["reason"] for item in items if item.get("reason")), "")

    if reason == "quotaExceeded":
        message = "YouTube's daily limit is used up. It resets at midnight Pacific time."
    elif reason in ("accessNotConfigured", "SERVICE_DISABLED"):
        name = next((n for part, n in _API_NAMES.items() if part in url), "YouTube API")
        message = f"Turn on the {name} in your Google Cloud project, then try again."
    else:
        message = f"{error.get('message') or 'YouTube returned an error'} (HTTP {status} {reason})"
    return YouTubeAPIError(message, reason, status)


class YouTubeClient:
    def __init__(self, session: Any, sleep: Callable[[float], None] = time.sleep) -> None:
        self.session = session
        self._sleep = sleep

    def request(
        self,
        method: str,
        url: str,
        *,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        for wait in (*_WAITS, None):
            try:
                response = self.session.request(
                    method, url, params=params, json=json, timeout=_TIMEOUT
                )
            except RefreshError as refresh_error:
                # Google's text can hold token details, so it is dropped here.
                if not refresh_error.retryable:
                    raise YouTubeAPIError(
                        "The YouTube sign-in has expired or was removed. Sign in again: "
                        ".venv/bin/python -m tools._youtube.cli login read",
                        "signInExpired",
                    ) from None
                error = YouTubeAPIError("Couldn't reach YouTube. Try again later.", "network")
            except (requests.ConnectionError, requests.Timeout, TransportError):
                error = YouTubeAPIError("Couldn't reach YouTube. Check the connection.", "network")
            else:
                if response.ok:
                    return response.json()
                error = _error_from(response, url)
                if response.status_code not in _RETRY_STATUS:
                    raise error
            if wait is None:
                raise error
            self._sleep(wait)
        raise AssertionError("unreachable")

    def _data(self, resource: str, **params: Any) -> dict[str, Any]:
        return self.request("GET", DATA_API + resource, params=params)

    def my_channel(self) -> dict[str, str]:
        items = self._data("channels", part="snippet,contentDetails", mine="true").get("items")
        if not items:
            raise YouTubeAPIError(
                "The account you chose has no YouTube channel. "
                "Sign in again and pick the account that owns your channel.",
                "noChannel",
            )
        channel = items[0]
        return {
            "id": channel["id"],
            "title": channel["snippet"]["title"],
            "uploads_playlist": channel["contentDetails"]["relatedPlaylists"]["uploads"],
        }

    def channel_id_for_handle(self, handle: str) -> str | None:
        items = self._data("channels", part="id", forHandle=handle).get("items")
        return items[0]["id"] if items else None

    def uploads(self, playlist_id: str | None = None) -> list[dict[str, Any]]:
        """Every video on the channel, private ones included."""
        playlist_id = playlist_id or self.my_channel()["uploads_playlist"]
        ids: list[str] = []
        page: dict[str, Any] = {}
        while True:
            more = {"pageToken": page["nextPageToken"]} if page else {}
            page = self._data(
                "playlistItems", part="contentDetails", playlistId=playlist_id, maxResults=50, **more
            )
            ids += [item["contentDetails"]["videoId"] for item in page.get("items", [])]
            if not page.get("nextPageToken"):
                break

        videos = []
        for start in range(0, len(ids), 50):
            batch = self._data(
                "videos", part="snippet,contentDetails,status", id=",".join(ids[start : start + 50])
            )
            for item in batch.get("items", []):
                videos.append({
                    "id": item["id"],
                    "title": item["snippet"]["title"],
                    "published_at": item["snippet"]["publishedAt"],
                    # Missing while YouTube is still processing the upload.
                    "duration_seconds": parse_duration(item["contentDetails"].get("duration", "PT0S")),
                    "privacy": item["status"]["privacyStatus"],
                })
        return videos

    def check_analytics(self) -> None:
        """One tiny query, so an Analytics API that is off shows up at sign-in."""
        self.request("GET", ANALYTICS_REPORTS, params={
            "ids": "channel==MINE", "metrics": "views",
            "startDate": "2026-12-01", "endDate": "2026-12-02",
        })

    def _reach_job(self) -> dict[str, Any] | None:
        """Our reach job, looking through every page of jobs before saying there is none."""
        params: dict[str, Any] | None = None
        while True:
            page = self.request("GET", REPORTING_JOBS, params=params)
            job = next((j for j in page.get("jobs", []) if j.get("reportTypeId") == REACH_REPORT), None)
            if job or not page.get("nextPageToken"):
                return job
            params = {"pageToken": page["nextPageToken"]}

    def ensure_reach_job(self) -> dict[str, Any]:
        """Switch on YouTube's daily thumbnail report, once."""
        job, created = self._reach_job(), False
        if not job:
            body = {"reportTypeId": REACH_REPORT, "name": "openmontage-reach"}
            try:
                job, created = self.request("POST", REPORTING_JOBS, json=body), True
            except YouTubeAPIError as error:
                # 409: an earlier try got through but its reply was lost.
                job = self._reach_job() if error.http_status == 409 else None
                if not job:
                    raise
        return {"id": job["id"], "created_at": job["createTime"], "created": created}
