import pytest
import requests
from google.auth.exceptions import RefreshError

from tests.tools.youtube_fakes import FakeResponse, FakeSession, api_error
from tools._youtube.client import YouTubeAPIError, YouTubeClient, parse_duration

REACH = "channel_reach_basic_a1"


def make(*responses):
    session, waits = FakeSession(responses), []
    return YouTubeClient(session, sleep=waits.append), session, waits


def video(video_id):
    return {
        "id": video_id,
        "snippet": {"title": f"Title {video_id}", "publishedAt": "2026-12-08T10:00:00Z"},
        "contentDetails": {"duration": "PT5M33S"},
        "status": {"privacyStatus": "public"},
    }


def test_parse_duration():
    texts = ("PT5M33S", "PT21S", "PT1H0M2S", "PT20M", "P0D", "P1DT1S")
    assert [parse_duration(t) for t in texts] == [333, 21, 3602, 1200, 0, 86401]


def test_retries_server_errors_with_growing_waits():
    client, session, waits = make(
        FakeResponse(503), requests.ConnectionError(), FakeResponse(200, {"ok": 1})
    )
    assert client.request("GET", "https://x") == {"ok": 1}
    assert len(session.calls) == 3 and waits[0] < waits[1]


@pytest.mark.parametrize("problem", [FakeResponse(503), requests.ConnectionError("boom")])
def test_gives_up_after_five_tries(problem):
    client, session, _ = make(*[problem] * 5)
    with pytest.raises(YouTubeAPIError):
        client.request("GET", "https://x")
    assert len(session.calls) == 5


def test_error_page_that_is_not_json_is_still_a_clear_error():
    client, _, _ = make(FakeResponse(400, ValueError("not json")))
    with pytest.raises(YouTubeAPIError, match="400"):
        client.request("GET", "https://x")


def test_quota_error_is_not_retried_and_says_when_it_resets():
    client, session, _ = make(api_error(403, "quotaExceeded"))
    with pytest.raises(YouTubeAPIError, match="midnight Pacific"):
        client.request("GET", "https://x")
    assert len(session.calls) == 1


def test_other_errors_keep_googles_message_and_reason():
    client, _, _ = make(api_error(404, "playlistNotFound", "The playlist cannot be found."))
    with pytest.raises(YouTubeAPIError, match="The playlist cannot be found.") as err:
        client.request("GET", "https://x")
    assert (err.value.reason, err.value.http_status) == ("playlistNotFound", 404)


@pytest.mark.parametrize(
    "url,name",
    [
        ("https://www.googleapis.com/youtube/v3/channels", "YouTube Data API v3"),
        ("https://youtubereporting.googleapis.com/v1/jobs", "YouTube Reporting API"),
    ],
)
def test_api_not_switched_on_names_the_api(url, name):
    client, _, _ = make(api_error(403, "accessNotConfigured"))
    with pytest.raises(YouTubeAPIError, match=name):
        client.request("GET", url)


def test_v1_style_disabled_error_is_recognised():
    body = {"error": {"code": 403, "status": "PERMISSION_DENIED", "message": "disabled",
                      "details": [{"reason": "SERVICE_DISABLED"}]}}
    client, _, _ = make(FakeResponse(403, body))
    with pytest.raises(YouTubeAPIError, match="Turn on the YouTube Reporting API"):
        client.request("GET", "https://youtubereporting.googleapis.com/v1/jobs")


def test_revoked_sign_in_gives_the_command_and_no_token():
    client, _, _ = make(RefreshError("invalid_grant secret-token-123"))
    with pytest.raises(YouTubeAPIError) as err:
        client.request("GET", "https://x")
    assert "tools._youtube.cli login read" in str(err.value)
    assert "secret-token-123" not in str(err.value)
    assert err.value.__suppress_context__


def test_google_outage_during_refresh_is_not_called_an_expired_sign_in():
    client, session, _ = make(RefreshError("503", retryable=True), FakeResponse(200, {"ok": 1}))
    assert client.request("GET", "https://x") == {"ok": 1}
    client, _, _ = make(*[RefreshError("503", retryable=True)] * 5)
    with pytest.raises(YouTubeAPIError, match="Couldn't reach YouTube"):
        client.request("GET", "https://x")


def test_analytics_check_notices_an_api_that_is_off():
    client, session, _ = make(FakeResponse(200, {"rows": []}), api_error(403, "accessNotConfigured"))
    client.check_analytics()
    assert session.calls[0][2]["ids"] == "channel==MINE"
    with pytest.raises(YouTubeAPIError, match="Turn on the YouTube Analytics API"):
        client.check_analytics()


def test_my_channel():
    body = {"items": [{"id": "UC1", "snippet": {"title": "Sample Studio"},
                       "contentDetails": {"relatedPlaylists": {"uploads": "UU1"}}}]}
    client, session, _ = make(FakeResponse(200, body))
    assert client.my_channel() == {
        "id": "UC1", "title": "Sample Studio", "uploads_playlist": "UU1"}
    assert session.calls[0][2]["mine"] == "true"


def test_my_channel_without_a_channel():
    client, _, _ = make(FakeResponse(200, {}))
    with pytest.raises(YouTubeAPIError, match="no YouTube channel"):
        client.my_channel()


def test_channel_id_for_handle():
    client, session, _ = make(FakeResponse(200, {"items": [{"id": "UC1"}]}), FakeResponse(200, {}))
    assert client.channel_id_for_handle("@SampleStudio") == "UC1"
    assert session.calls[0][2]["forHandle"] == "@SampleStudio"
    assert client.channel_id_for_handle("@nobody") is None


def test_uploads_reads_every_page():
    ids = [f"v{i}" for i in range(51)]
    listing = lambda part, **more: FakeResponse(
        200, {"items": [{"contentDetails": {"videoId": i}} for i in part], **more})
    client, session, _ = make(
        listing(ids[:50], nextPageToken="p2"),
        listing(ids[50:]),
        FakeResponse(200, {"items": [video(i) for i in ids[:50]]}),
        FakeResponse(200, {"items": [video(i) for i in ids[50:]]}),
    )
    got = client.uploads("UU1")
    assert [v["id"] for v in got] == ids
    assert got[0] == {"id": "v0", "title": "Title v0", "published_at": "2026-12-08T10:00:00Z",
                      "duration_seconds": 333, "privacy": "public"}
    assert session.calls[1][2]["pageToken"] == "p2"
    assert session.calls[-1][2]["id"] == "v50"


def test_uploads_on_an_empty_channel():
    client, session, _ = make(FakeResponse(200, {"items": []}))
    assert client.uploads("UU1") == []
    assert len(session.calls) == 1


def test_video_still_processing_has_no_length_yet():
    unfinished = video("v1")
    unfinished["contentDetails"] = {}
    client, _, _ = make(
        FakeResponse(200, {"items": [{"contentDetails": {"videoId": "v1"}}]}),
        FakeResponse(200, {"items": [unfinished]}),
    )
    assert client.uploads("UU1")[0]["duration_seconds"] == 0


def test_reach_job_reused_when_it_exists():
    client, session, _ = make(FakeResponse(200, {"jobs": [{"id": "j1", "reportTypeId": REACH, "createTime": "2026-12-01T08:00:00Z"}]}))
    assert client.ensure_reach_job() == {"id": "j1", "created_at": "2026-12-01T08:00:00Z", "created": False}
    assert [c[0] for c in session.calls] == ["GET"]


def test_reach_job_created_once():
    client, session, _ = make(
        FakeResponse(200, {"jobs": [{"id": "j9", "reportTypeId": "other"}]}),
        FakeResponse(200, {"id": "j2", "reportTypeId": REACH, "createTime": "2026-12-26T08:00:00Z"}),
    )
    assert client.ensure_reach_job() == {"id": "j2", "created_at": "2026-12-26T08:00:00Z", "created": True}
    assert session.calls[1][3]["reportTypeId"] == REACH


def test_reach_job_that_already_exists_after_a_lost_reply():
    # The create call went through but its reply was lost, so the retry gets 409.
    client, _, _ = make(
        FakeResponse(200, {}),
        requests.ConnectionError(),
        api_error(409, "alreadyExists"),
        FakeResponse(200, {"jobs": [{"id": "j3", "reportTypeId": REACH, "createTime": "2026-12-26T08:00:00Z"}]}),
    )
    assert client.ensure_reach_job() == {"id": "j3", "created_at": "2026-12-26T08:00:00Z", "created": False}


def test_reach_job_found_on_a_later_page():
    client, session, _ = make(
        FakeResponse(200, {"jobs": [{"id": "j9", "reportTypeId": "other"}], "nextPageToken": "p2"}),
        FakeResponse(200, {"jobs": [{"id": "j4", "reportTypeId": REACH, "createTime": "2026-12-01T08:00:00Z"}]}),
    )
    assert client.ensure_reach_job() == {"id": "j4", "created_at": "2026-12-01T08:00:00Z", "created": False}
    assert [c[0] for c in session.calls] == ["GET", "GET"]
    assert session.calls[1][2] == {"pageToken": "p2"}
