import json
from pathlib import Path
import stat
import traceback
from types import SimpleNamespace

import pytest
import requests

from tools._youtube import auth, cli, store
from tools._youtube.client import YouTubeAPIError

READONLY = "https://www.googleapis.com/auth/youtube.readonly"
ANALYTICS = "https://www.googleapis.com/auth/yt-analytics.readonly"
SECRETS = ("access-1", "refresh-1", "client-secret-1")
APP_KEY = {"installed": {
    "client_id": "id-1", "client_secret": "client-secret-1", "redirect_uris": ["http://localhost"],
    "auth_uri": "https://accounts.google.com/o/oauth2/auth",
    "token_uri": "https://oauth2.googleapis.com/token"}}


@pytest.fixture(autouse=True)
def revoked(tmp_path, monkeypatch):
    """Keep every test away from the real sign-in, and record cancelled tokens."""
    monkeypatch.setattr(auth, "CONFIG_DIR", tmp_path / "config")
    monkeypatch.setattr(store, "DATA_DIR", tmp_path / "projects" / "_youtube")
    monkeypatch.setenv("YOUTUBE_CHANNEL_HANDLE", "@SampleStudio")
    auth.CONFIG_DIR.mkdir()
    (auth.CONFIG_DIR / "client_secret_abc.json").write_text(json.dumps(APP_KEY))
    tokens = []
    monkeypatch.setattr(auth, "_revoke", lambda token: tokens.append(token) or True)
    return tokens


class FakeClient:
    analytics_error = None

    def __init__(self, mine, ours, job_error=None):
        self.mine, self.ours, self.job_error, self.jobs = mine, ours, job_error, 0

    def my_channel(self):
        title = "Sample Studio" if self.mine == "UC_ours" else "Someone Else"
        return {"id": self.mine, "title": title, "uploads_playlist": "UU"}

    def channel_id_for_handle(self, handle):
        assert handle == "@SampleStudio"
        return self.ours

    def check_analytics(self):
        if self.analytics_error:
            raise self.analytics_error

    def ensure_reach_job(self):
        if self.job_error:
            raise self.job_error
        self.jobs += 1
        return {"id": "j1", "created_at": "2026-12-01T08:00:00Z", "created": self.jobs == 1}


def creds(granted=(READONLY, ANALYTICS), refresh="refresh-1", drop=()):
    saved = {"token": "access-1", "refresh_token": refresh, "client_id": "id-1",
             "client_secret": "client-secret-1", "token_uri": "https://oauth2.googleapis.com/token"}
    saved = {k: v for k, v in saved.items() if k not in drop}
    return SimpleNamespace(token="access-1", refresh_token=refresh,
                           granted_scopes=list(granted), to_json=lambda: json.dumps(saved))


def sign_in(mine="UC_ours", ours="UC_ours", granted=(READONLY, ANALYTICS), job_error=None, **creds_kw):
    return auth.login("read", run_flow=lambda key, scopes: creds(granted, **creds_kw),
                      make_client=lambda c: FakeClient(mine, ours, job_error))


def nothing_saved():
    return not auth.has_token() and not (store.DATA_DIR / "channel.json").exists()


def mode(path):
    return stat.S_IMODE(path.stat().st_mode)


def test_login_saves_private_token_and_channel():
    data = sign_in()
    assert mode(auth.CONFIG_DIR / "read.json") == 0o600
    assert mode(auth.CONFIG_DIR / "client_secret_abc.json") == 0o600
    assert mode(auth.CONFIG_DIR) == 0o700
    assert data["channel_id"] == "UC_ours" and data["reach_job"] == {"id": "j1", "first_seen": "2026-12-01"}
    assert store.load() == data
    saved = (store.DATA_DIR / "channel.json").read_text()
    assert not any(secret in saved for secret in SECRETS)


@pytest.mark.parametrize("value", [None, "", "  "])
def test_login_needs_a_channel_handle_before_the_browser_opens(monkeypatch, value):
    if value is None:
        monkeypatch.delenv("YOUTUBE_CHANNEL_HANDLE")
    else:
        monkeypatch.setenv("YOUTUBE_CHANNEL_HANDLE", value)
    opened = []
    with pytest.raises(auth.YouTubeAuthError, match="YOUTUBE_CHANNEL_HANDLE"):
        auth.login("read", run_flow=lambda key, scopes: opened.append(key) or creds(),
                   make_client=lambda c: FakeClient("UC_ours", "UC_ours"))
    assert opened == [] and nothing_saved()


def test_cli_reads_the_handle_from_the_env_file(monkeypatch):
    loaded = []
    monkeypatch.setattr(cli, "load_env", lambda: loaded.append(True))
    monkeypatch.setattr(auth, "login", lambda kind: {"title": "Sample Studio"} if loaded else None)
    assert cli.main(["login", "read"]) == 0


def test_login_asks_only_for_read_permissions():
    asked = []
    auth.login("read", run_flow=lambda key, scopes: asked.extend(scopes) or creds(),
               make_client=lambda c: FakeClient("UC_ours", "UC_ours"))
    assert sorted(asked) == [READONLY, ANALYTICS]


def test_wrong_channel_is_revoked_and_nothing_is_saved(revoked):
    with pytest.raises(auth.YouTubeAuthError, match="Someone Else.*@SampleStudio"):
        sign_in(mine="UC_other")
    assert nothing_saved() and revoked == ["refresh-1"]


def test_unknown_handle_never_unlocks_any_channel():
    with pytest.raises(auth.YouTubeAuthError):
        sign_in(mine="UC_other", ours=None)
    assert nothing_saved()


def test_later_logins_use_the_saved_channel_id_not_the_handle():
    store.save({"channel_id": "UC_ours", "links": {}})
    sign_in(mine="UC_ours", ours=None)  # the handle was changed
    assert auth.has_token()


def test_saved_channel_id_wins_over_a_handle_someone_else_took():
    store.save({"channel_id": "UC_ours", "links": {}})
    with pytest.raises(auth.YouTubeAuthError):
        sign_in(mine="UC_other", ours="UC_other")


def test_unticked_permission_is_named(revoked):
    with pytest.raises(auth.YouTubeAuthError, match="yt-analytics.readonly"):
        sign_in(granted=[READONLY])
    assert nothing_saved() and revoked == ["refresh-1"]


def test_report_switch_failure_saves_nothing(revoked):
    with pytest.raises(YouTubeAPIError, match="Turn on"):
        sign_in(job_error=YouTubeAPIError("Turn on the YouTube Reporting API"))
    assert nothing_saved() and revoked == ["refresh-1"]


def test_analytics_api_that_is_off_is_noticed_at_sign_in(monkeypatch):
    error = YouTubeAPIError("Turn on the YouTube Analytics API")
    monkeypatch.setattr(FakeClient, "analytics_error", error)
    with pytest.raises(YouTubeAPIError, match="Analytics"):
        sign_in()
    assert nothing_saved()


def test_failed_second_login_leaves_the_working_sign_in_alone(revoked):
    sign_in()
    with pytest.raises(YouTubeAPIError):
        sign_in(job_error=YouTubeAPIError("Couldn't reach YouTube"))
    assert auth.has_token() and revoked == []


def test_second_login_keeps_confirmed_links():
    first = sign_in()
    first["links"] = {"vid1": "sample-show-s01e02"}
    store.save(first)
    again = sign_in()
    assert again["links"] == {"vid1": "sample-show-s01e02"}


@pytest.mark.parametrize("names,message", [
    ([], "client_secret"),
    (["client_secret_a.json", "client_secret_b.json"], "more than one"),
])
def test_app_key_must_be_exactly_one_file(names, message):
    (auth.CONFIG_DIR / "client_secret_abc.json").unlink()
    for name in names:
        (auth.CONFIG_DIR / name).write_text("{}")
    with pytest.raises(auth.YouTubeAuthError, match=message):
        sign_in()


def scope_warning():
    warning = Warning("Scope has changed refresh-1")
    warning.new_scope = [READONLY]
    warning.token = {"access_token": "access-1", "refresh_token": "refresh-1"}
    return warning


def sign_in_failures():
    from google_auth_oauthlib.flow import WSGITimeoutError
    from oauthlib.oauth2 import AccessDeniedError, InvalidClientError

    return [
        (scope_warning(), "tick every box.*yt-analytics.readonly"),
        (WSGITimeoutError("Timed out"), "5 minutes"),
        (AccessDeniedError(), "access_denied"),
        (InvalidClientError(), "invalid_client"),
        (requests.ConnectionError("refresh-1"), "connection"),
    ]


@pytest.mark.parametrize("index", range(5))
def test_browser_problems_become_clear_errors(monkeypatch, index):
    # Uses Google's real library up to the point where it opens the browser.
    from google_auth_oauthlib.flow import InstalledAppFlow

    problem, message = sign_in_failures()[index]
    opened = {}

    def fail(self, **options):
        opened.update(options)
        raise problem

    monkeypatch.setattr(InstalledAppFlow, "run_local_server", fail)
    with pytest.raises(auth.YouTubeAuthError, match=message) as err:
        auth.login("read")
    assert opened["host"] == "127.0.0.1" and opened["port"] == 0
    assert "refresh-1" not in "".join(traceback.format_exception(err.type, err.value, err.tb))
    assert nothing_saved()


def test_unticked_permission_cancels_the_access_google_already_gave(monkeypatch, revoked):
    from google_auth_oauthlib.flow import InstalledAppFlow

    def fail(self, **options):
        raise scope_warning()

    monkeypatch.setattr(InstalledAppFlow, "run_local_server", fail)
    with pytest.raises(auth.YouTubeAuthError):
        auth.login("read")
    assert revoked == ["refresh-1"]


@pytest.mark.parametrize("contents", ["not json", "{}"])
def test_wrong_kind_of_app_key(contents):
    (auth.CONFIG_DIR / "client_secret_abc.json").write_text(contents)
    with pytest.raises(auth.YouTubeAuthError, match="Desktop app"):
        auth.login("read")


def test_client_refuses_a_different_channel(monkeypatch):
    sign_in()
    monkeypatch.setattr(auth, "YouTubeClient", lambda session: FakeClient("UC_other", "UC_ours"))
    with pytest.raises(auth.YouTubeAuthError, match="@SampleStudio"):
        auth.client()


def test_client_for_our_channel(monkeypatch):
    sign_in()
    sessions = []
    monkeypatch.setattr(auth, "YouTubeClient",
                        lambda session: sessions.append(session) or FakeClient("UC_ours", None))
    assert auth.client().my_channel()["id"] == "UC_ours"
    assert sessions[0].credentials.refresh_token == "refresh-1"


@pytest.mark.parametrize("contents", [None, "not json", "{}"])
def test_client_without_a_usable_sign_in(contents):
    if contents is not None:
        (auth.CONFIG_DIR / "read.json").write_text(contents)
    with pytest.raises(auth.YouTubeAuthError, match="tools._youtube.cli login read"):
        auth.client()


def test_revoke_sends_the_token_in_the_body(monkeypatch):
    monkeypatch.undo()  # back to the real _revoke
    sent = {}

    def post(url, **options):
        sent.update(options, url=url)
        return SimpleNamespace(ok=True)

    monkeypatch.setattr(auth.requests, "post", post)
    assert auth._revoke("refresh-1") is True
    assert "refresh-1" not in sent["url"] and "params" not in sent
    assert sent["data"] == {"token": "refresh-1"} and sent["timeout"]


def fill_data_folder():
    for name in ("snapshots", "reach", "niche"):
        (store.DATA_DIR / name).mkdir(parents=True)
        (store.DATA_DIR / name / "x.json").write_text("{}")
    (store.DATA_DIR / "LEARNINGS.md").write_text("mine")


def test_disconnect_revokes_and_removes_only_youtube_data(revoked):
    sign_in()
    fill_data_folder()
    auth.disconnect()
    assert revoked == ["refresh-1"] and not auth.has_token()
    assert [p.name for p in store.DATA_DIR.iterdir()] == ["LEARNINGS.md"]


def test_disconnect_still_removes_files_when_google_is_unreachable(monkeypatch):
    sign_in()
    monkeypatch.setattr(auth, "_revoke", lambda token: False)
    report = "\n".join(auth.disconnect())
    assert not auth.has_token()
    assert "https://myaccount.google.com/permissions" in report


def test_disconnect_when_never_connected():
    assert auth.disconnect() == []


def test_cli_disconnect_needs_yes(capsys):
    sign_in()
    assert cli.main(["disconnect"]) == 2 and auth.has_token()
    assert "--yes" in capsys.readouterr().out
    assert cli.main(["disconnect", "--yes"]) == 0 and not auth.has_token()


def test_cli_login_reports_the_channel_and_never_a_token(capsys, monkeypatch):
    real = auth.login
    monkeypatch.setattr(auth, "login", lambda kind: real(
        kind, run_flow=lambda key, scopes: creds(), make_client=lambda c: FakeClient("UC_ours", "UC_ours")))
    assert cli.main(["login", "read"]) == 0
    out = "".join(capsys.readouterr())
    assert "Sample Studio" in out and "thumbnail reports: on" in out
    assert not any(secret in out for secret in SECRETS)


def test_cli_prints_one_line_for_expected_errors(capsys, monkeypatch):
    def fail(kind):
        raise auth.YouTubeAuthError("Wrong channel")
    monkeypatch.setattr(auth, "login", fail)
    assert cli.main(["login", "read"]) == 1
    assert "".join(capsys.readouterr()).strip() == "Wrong channel"


def test_store_is_empty_before_the_first_login():
    assert store.load() == {"links": {}}


@pytest.mark.parametrize("bad", [{"refresh": None}, {"drop": ("client_secret",)}])
def test_second_login_without_a_lasting_token_keeps_the_working_one(revoked, bad):
    from google.oauth2.credentials import Credentials

    sign_in()
    before = (auth.CONFIG_DIR / "read.json").read_text()
    with pytest.raises(auth.YouTubeAuthError, match="nothing was saved"):
        sign_in(**bad)
    assert (auth.CONFIG_DIR / "read.json").read_text() == before
    Credentials.from_authorized_user_file(str(auth.CONFIG_DIR / "read.json"))  # still loads
    assert revoked == []  # a working sign-in exists, so nothing is cancelled
    assert not list(auth.CONFIG_DIR.glob(".*.tmp"))


def test_first_login_without_a_refresh_token_saves_nothing(revoked):
    with pytest.raises(auth.YouTubeAuthError):
        sign_in(refresh=None)
    assert nothing_saved() and revoked == ["access-1"]


def _token_replace_fails(real):
    """os.replace that fails only for token files, as a full disk might; other saves still work."""
    def replace(src, dst):
        if Path(dst).parent == auth.CONFIG_DIR:
            raise OSError("disk full")
        return real(src, dst)
    return replace


def test_failed_token_write_changes_nothing_and_leaves_no_temp_file(revoked, monkeypatch):
    first = sign_in()
    before = (auth.CONFIG_DIR / "read.json").read_text()

    monkeypatch.setattr(auth.os, "replace", _token_replace_fails(auth.os.replace))
    with pytest.raises(OSError):
        sign_in()
    assert (auth.CONFIG_DIR / "read.json").read_text() == before
    assert store.load() == first
    assert not list(auth.CONFIG_DIR.glob(".*.tmp"))


def test_failed_first_token_write_locks_no_channel(revoked, monkeypatch):
    monkeypatch.setattr(auth.os, "replace", _token_replace_fails(auth.os.replace))
    with pytest.raises(OSError):
        sign_in()
    assert nothing_saved()
    assert not list(auth.CONFIG_DIR.glob(".*.tmp"))


def test_disconnect_removes_a_temp_token_left_by_a_crash(revoked):
    sign_in()
    stray = auth.CONFIG_DIR / ".read.json.tmp"
    stray.write_text("half a token")
    auth.disconnect()
    assert not stray.exists()


def _channel_replace_fails(real):
    """os.replace that fails only for channel.json; token writes still work."""
    def replace(src, dst):
        if Path(dst).name == "channel.json":
            raise OSError("disk full")
        return real(src, dst)
    return replace


def test_first_login_whose_channel_save_fails_keeps_no_token(revoked, monkeypatch):
    monkeypatch.setattr(store.os, "replace", _channel_replace_fails(store.os.replace))
    with pytest.raises(OSError):
        sign_in()
    assert nothing_saved() and revoked == ["refresh-1"]
    assert not (store.DATA_DIR / "channel.json.tmp").exists()


def test_repeat_login_whose_channel_save_fails_restores_the_old_token(revoked, monkeypatch):
    first = sign_in()
    before = (auth.CONFIG_DIR / "read.json").read_text()
    # the second login brings a different token
    monkeypatch.setattr(auth, "_lasting_token_json", lambda credentials: before.replace("access-1", "access-2"))
    monkeypatch.setattr(store.os, "replace", _channel_replace_fails(store.os.replace))
    with pytest.raises(OSError):
        sign_in()
    assert (auth.CONFIG_DIR / "read.json").read_text() == before
    assert store.load() == first
    assert not (store.DATA_DIR / "channel.json.tmp").exists()
    assert not list(auth.CONFIG_DIR.glob(".*.tmp"))
    assert revoked == []  # the working sign-in stays usable
