"""YouTube sign-in, locked to one channel. Secrets stay in CONFIG_DIR."""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Any, Callable

import requests

from tools._youtube import store
from tools._youtube.client import YouTubeAPIError, YouTubeClient

CONFIG_DIR = Path.home() / ".config" / "openmontage" / "youtube"
SCOPES = {
    "read": [
        "https://www.googleapis.com/auth/youtube.readonly",
        "https://www.googleapis.com/auth/yt-analytics.readonly",
    ],
}
# What `disconnect` deletes from store.DATA_DIR. Notes written by hand stay.
_YOUTUBE_DATA = ("channel.json", "snapshots", "reach", "niche")


class YouTubeAuthError(Exception):
    """A sign-in problem, in words the user can act on."""


def channel_handle() -> str:
    """The one channel this machine may use, from .env."""
    handle = os.environ.get("YOUTUBE_CHANNEL_HANDLE", "").strip()
    if not handle:
        raise YouTubeAuthError("Set YOUTUBE_CHANNEL_HANDLE in .env to your channel, e.g. @YourChannel")
    return handle


def _token_path(kind: str) -> Path:
    return CONFIG_DIR / f"{kind}.json"


def has_token(kind: str = "read") -> bool:
    return _token_path(kind).exists()


def _app_key() -> Path:
    keys = sorted(CONFIG_DIR.glob("client_secret*.json"))
    if not keys:
        raise YouTubeAuthError(
            f"No app key found. Put the client_secret file you downloaded from Google in {CONFIG_DIR}"
        )
    if len(keys) > 1:
        raise YouTubeAuthError(f"There is more than one client_secret file in {CONFIG_DIR}. Keep one.")
    return keys[0]


def _missing_permission_error(kind: str, granted: list[str]) -> YouTubeAuthError:
    missing = ", ".join(s.rsplit("/", 1)[-1] for s in SCOPES[kind] if s not in granted)
    return YouTubeAuthError(
        f"Google didn't grant every permission. Sign in again and tick every box. Missing: {missing}"
    )


def _browser_flow(key: Path, scopes: list[str]) -> Any:
    # Imported here so the tool registry still loads on machines without the library.
    from google_auth_oauthlib.flow import InstalledAppFlow, WSGITimeoutError
    from oauthlib.oauth2 import OAuth2Error

    try:
        flow = InstalledAppFlow.from_client_secrets_file(str(key), scopes=scopes)
    except (ValueError, KeyError):
        raise YouTubeAuthError(
            f"{key.name} isn't a usable app key. Create an OAuth client of type Desktop app "
            "in Google Cloud and download its JSON file again."
        ) from None
    try:
        return flow.run_local_server(
            host="127.0.0.1", port=0, timeout_seconds=300, prompt="consent"
        )
    except WSGITimeoutError:
        message = "Sign-in wasn't finished within 5 minutes. Run the command again."
    except OAuth2Error as error:  # .error is a short code such as access_denied
        message = f"Google didn't complete the sign-in ({error.error}). Nothing was saved."
    except requests.RequestException:
        message = "The connection to Google was lost during sign-in. Run the command again."
    raise YouTubeAuthError(message)


def _revoke(token: str) -> bool:
    try:
        return requests.post(
            "https://oauth2.googleapis.com/revoke", data={"token": token}, timeout=30
        ).ok
    except requests.RequestException:
        return False


def _is_our_channel(client: YouTubeClient, channel_id: str) -> bool:
    ours = store.load().get("channel_id") or client.channel_id_for_handle(channel_handle())
    return channel_id == ours


def _session_client(credentials: Any) -> YouTubeClient:
    from google.auth.transport.requests import AuthorizedSession

    return YouTubeClient(AuthorizedSession(credentials))


def _write_private(path: Path, text: str) -> None:
    """Write a 0600 file atomically: a crash mid-write never leaves a half-written token."""
    tmp = _tmp_path(path)
    tmp.unlink(missing_ok=True)
    try:
        descriptor = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            file.write(text)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)  # gone after a good replace; never left behind by a failed one


def _tmp_path(path: Path) -> Path:
    return path.with_name(f".{path.name}.tmp")


def _lasting_token_json(credentials: Any) -> str:
    """The credentials as JSON, only if they can sign in again later (refresh token included)."""
    from google.oauth2.credentials import Credentials

    if not credentials.refresh_token:
        raise YouTubeAuthError(
            "Google didn't send a lasting sign-in (no refresh token), so nothing was saved. "
            "Sign in again; if this repeats, remove the app's access at "
            "https://myaccount.google.com/permissions and then sign in."
        )
    text = credentials.to_json()
    try:
        Credentials.from_authorized_user_info(json.loads(text))
    except (ValueError, KeyError):
        raise YouTubeAuthError(
            "The sign-in Google returned can't be reloaded, so nothing was saved. Sign in again."
        ) from None
    return text


def login(
    kind: str = "read",
    *,
    run_flow: Callable[[Path, list[str]], Any] | None = None,
    make_client: Callable[[Any], Any] | None = None,
) -> dict[str, Any]:
    """Sign in through the browser. Saves nothing unless every check passes."""
    handle = channel_handle()
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_DIR.chmod(0o700)
    key = _app_key()
    key.chmod(0o600)

    try:
        credentials = (run_flow or _browser_flow)(key, SCOPES[kind])
    except Warning as warning:  # how oauthlib reports an unticked permission
        token = getattr(warning, "token", None) or {}
        if token and not has_token(kind):
            _revoke(token.get("refresh_token") or token["access_token"])
        raise _missing_permission_error(kind, getattr(warning, "new_scope", [])) from None

    wrong_channel = False
    try:
        granted = credentials.granted_scopes or SCOPES[kind]
        if not set(SCOPES[kind]) <= set(granted):
            raise _missing_permission_error(kind, granted)
        token_json = _lasting_token_json(credentials)  # checked before anything replaces a working sign-in
        client = (make_client or _session_client)(credentials)
        channel = client.my_channel()
        if not _is_our_channel(client, channel["id"]):
            wrong_channel = True
            raise YouTubeAuthError(
                f"You chose the channel \"{channel['title']}\", but this only works with "
                f"{handle}. Nothing was saved. Sign in again and pick that channel."
            )
        client.check_analytics()
        job = client.ensure_reach_job()
    except (YouTubeAuthError, YouTubeAPIError):
        # Cancelling can also end an earlier sign-in to the same app, so a
        # network hiccup must not do it while a working sign-in is saved.
        if wrong_channel or not has_token(kind):
            _revoke(credentials.refresh_token or credentials.token)
        raise

    data = store.load()
    data.update(
        channel_id=channel["id"],
        title=channel["title"],
        reach_job={"id": job["id"], "first_seen": job["created_at"][:10]},
    )
    # Token first: if it can't be written, the saved channel stays as it was. If the channel
    # can't be saved after it, put the previous token back, so a failed login changes nothing.
    token_path = _token_path(kind)
    previous = token_path.read_text(encoding="utf-8") if token_path.exists() else None
    _write_private(token_path, token_json)
    try:
        store.save(data)
    except BaseException:
        if previous is None:  # first login: keep nothing, and cancel the access Google just gave
            token_path.unlink(missing_ok=True)
            _revoke(credentials.refresh_token or credentials.token)
        else:
            _write_private(token_path, previous)
        raise
    return data


def client(kind: str = "read") -> YouTubeClient:
    """A client for the saved sign-in, after checking it is still our channel."""
    from google.oauth2.credentials import Credentials

    try:
        credentials = Credentials.from_authorized_user_file(str(_token_path(kind)))
    except (OSError, ValueError):
        raise YouTubeAuthError(
            f"Not signed in to YouTube. Run: .venv/bin/python -m tools._youtube.cli login {kind}"
        ) from None
    youtube = _session_client(credentials)
    channel = youtube.my_channel()
    if not _is_our_channel(youtube, channel["id"]):
        raise YouTubeAuthError(
            f"The saved sign-in is for \"{channel['title']}\", not {channel_handle()}. Sign in again."
        )
    return youtube


def disconnect() -> list[str]:
    """Cancel access and delete the tokens and all data that came from YouTube."""
    report = []
    for kind in SCOPES:
        path = _token_path(kind)
        _tmp_path(path).unlink(missing_ok=True)  # left by a crash mid-write
        if not path.exists():
            continue
        try:
            token = json.loads(path.read_text(encoding="utf-8"))["refresh_token"]
        except (ValueError, KeyError, TypeError):
            token = ""
        if not (token and _revoke(token)):
            report.append(
                "Couldn't cancel access with Google. Remove it yourself at "
                "https://myaccount.google.com/permissions"
            )
        path.unlink()
        report.append(f"Deleted the {kind} sign-in")
    for name in _YOUTUBE_DATA:
        path = store.DATA_DIR / name
        if path.is_dir():
            shutil.rmtree(path)
        elif path.exists():
            path.unlink()
        else:
            continue
        report.append(f"Deleted {name}")
    return report
