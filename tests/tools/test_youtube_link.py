import pytest

from tools._youtube import auth, store
from tools._youtube.client import YouTubeAPIError
from tools.analysis import youtube_analytics
from tools.analysis.youtube_analytics import YouTubeAnalytics, episode_id, propose

# Three ways a channel might number its episodes.
E01 = {"id": "video-ep1", "duration_seconds": 333,
       "title": "Sample Show | EP 1: The Big Race | Cartoon"}
E02 = {"id": "video-ep2", "duration_seconds": 455,
       "title": "The Old Map | Sample Show Ep 2 | Cartoon"}
E03 = {"id": "video-ep3", "duration_seconds": 460,
       "title": "Sample Show, Episode 3: The Missing Star"}
PROJECTS = [
    {"id": "sample-show-s01e01", "durations": []},
    {"id": "sample-show-s01e01-puppet", "durations": []},
    {"id": "sample-show-s01e02", "durations": [454.667, 455.2]},
    {"id": "sample-show-s01e02-launch-reel", "durations": [20.2, 21.6]},
    {"id": "sample-show-s01e03", "durations": [459.188, 23.133]},
    {"id": "sample-show-s01e03-launch-reel", "durations": [23.133]},
]


def test_episode_id():
    texts = (E01["title"], E02["title"], E03["title"], "sample-show-s01e03", "S02E12: X", "Deep 5 fun")
    assert [episode_id(t) for t in texts] == [(None, 1), (None, 2), (None, 3), (1, 3), (2, 12), None]
    long_form = ("Show Season 2 Episode 1", "Show season 2, Ep. 1", "Show S2 Ep 1", "Show Season 02 - Episode 01")
    assert [episode_id(t) for t in long_form] == [(2, 1)] * 4


def test_another_season_is_not_a_match():
    s2e3 = {"id": "video-s2e3", "duration_seconds": 460, "title": "Sample Show S02E03"}
    got = propose([s2e3], PROJECTS)[0]
    assert got["match"] is None and got["candidates"] == []
    assert propose([{**s2e3, "title": "Sample Show Season 2 Episode 3"}], PROJECTS)[0]["match"] is None
    s1e3 = {**s2e3, "title": "Sample Show S01E03"}
    assert propose([s1e3], PROJECTS)[0]["match"] == "sample-show-s01e03"


def test_matches_by_episode_and_length():
    got = {p["video_id"]: p for p in propose([E01, E02, E03], PROJECTS)}
    assert got[E02["id"]]["match"] == "sample-show-s01e02"
    assert got[E03["id"]]["match"] == "sample-show-s01e03"
    assert got[E01["id"]]["match"] is None
    assert got[E01["id"]]["candidates"] == ["sample-show-s01e01", "sample-show-s01e01-puppet"]


def test_two_projects_with_the_same_length_are_not_guessed():
    short = {"id": "s", "title": "Can you solve it? #shorts", "duration_seconds": 23}
    got = propose([short], PROJECTS)[0]
    assert got["match"] is None
    assert got["candidates"] == ["sample-show-s01e03", "sample-show-s01e03-launch-reel"]


def test_length_alone_is_never_a_match():
    short = {"id": "s", "title": "Can you solve it? #shorts", "duration_seconds": 21}
    got = propose([short], PROJECTS)[0]
    assert (got["match"], got["candidates"]) == (None, ["sample-show-s01e02-launch-reel"])


def test_same_length_but_another_episode_is_not_a_match():
    video = {"id": "x", "title": "Sample Show Episode 4", "duration_seconds": 455}
    assert propose([video], PROJECTS)[0]["match"] is None


@pytest.fixture
def channel(tmp_path, monkeypatch):
    """A signed-in tool with three projects on disk and three videos online."""
    monkeypatch.setenv("YOUTUBE_PROJECT_PREFIX", "sample-show-")
    projects = tmp_path / "projects"
    for project in ("sample-show-s01e01", "sample-show-s01e02", "sample-show-s01e03",
                    "sample-show-series", "other-project"):
        (projects / project / "renders" / "publish").mkdir(parents=True)
    lengths = {"sample-show-s01e02": 454.667, "sample-show-s01e03": 459.188,
               "other-project": 333.0}
    for project in lengths:
        (projects / project / "renders" / "publish" / "final.mp4").write_bytes(b"")
    monkeypatch.setattr(youtube_analytics, "PROJECTS_DIR", projects)
    monkeypatch.setattr(youtube_analytics, "video_seconds", lambda path: lengths[path.parts[-4]])
    monkeypatch.setattr(store, "DATA_DIR", projects / "_youtube")

    class Client:
        def uploads(self):
            return [E01, E02, E03]

    monkeypatch.setattr(auth, "client", lambda kind="read": Client())
    store.save({"channel_id": "UC_ours", "links": {}})


def link(**inputs):
    return YouTubeAnalytics().execute({"operation": "link", **inputs})


def test_link_proposes_without_saving(channel):
    result = link()
    assert result.success, result.error
    matches = {p["video_id"]: p["match"] for p in result.data["proposed"]}
    assert matches == {E01["id"]: None, E02["id"]: "sample-show-s01e02",
                       E03["id"]: "sample-show-s01e03"}
    assert result.data["linked"] == {} and store.load()["links"] == {}


def test_link_saves_and_merges_confirmed_links(channel):
    link(links={E02["id"]: "sample-show-s01e02"})
    result = link(links={E01["id"]: None})
    expected = {E02["id"]: "sample-show-s01e02", E01["id"]: None}
    assert result.data["linked"] == expected
    assert store.load() == {"channel_id": "UC_ours", "links": expected}


def test_linked_videos_are_not_proposed_again(channel):
    result = link(links={E02["id"]: "sample-show-s01e02", E01["id"]: None})
    assert [p["video_id"] for p in result.data["proposed"]] == [E03["id"]]


@pytest.mark.parametrize("links,message", [
    ({"nope": "sample-show-s01e02"}, "not on the channel"),
    ({E02["id"]: "other-project"}, "sample-show-"),
    ({E02["id"]: "sample-show-s01e99"}, "doesn't exist"),
    ({E02["id"]: "sample-show-s01e02/../../x"}, "doesn't exist"),
])
def test_bad_links_are_refused_and_nothing_is_saved(channel, links, message):
    result = link(links={E03["id"]: "sample-show-s01e03", **links})
    assert not result.success and message in result.error
    assert store.load()["links"] == {}


def test_without_a_prefix_every_project_can_be_linked(channel, monkeypatch):
    monkeypatch.delenv("YOUTUBE_PROJECT_PREFIX")
    result = link(links={E01["id"]: "other-project"})
    assert result.success, result.error
    assert store.load()["links"] == {E01["id"]: "other-project"}
    assert not link(links={E02["id"]: "_youtube"}).success  # internal folders are never projects


def test_not_signed_in(tmp_path, monkeypatch):
    monkeypatch.setattr(auth, "CONFIG_DIR", tmp_path)
    result = link()
    assert not result.success and "tools._youtube.cli login read" in result.error


def test_youtube_errors_are_passed_on(channel, monkeypatch):
    def fail(kind="read"):
        raise YouTubeAPIError("It resets at midnight Pacific time.")
    monkeypatch.setattr(auth, "client", fail)
    assert "midnight Pacific" in link().error


def test_unknown_operation():
    result = YouTubeAnalytics().execute({"operation": "publish"})
    assert not result.success and "link" in result.error


def test_registry_finds_the_tool(tmp_path, monkeypatch):
    from tools.tool_registry import registry

    registry.ensure_discovered()
    tool = registry.get("youtube_analytics")
    monkeypatch.setattr(auth, "CONFIG_DIR", tmp_path)
    assert tool.get_status().value == "unavailable"
    (tmp_path / "read.json").write_text("{}")
    assert tool.get_status().value == "available"


def test_unreadable_video_has_no_length(tmp_path):
    broken = tmp_path / "broken.mp4"
    broken.write_bytes(b"not a video")
    assert youtube_analytics.video_seconds(broken) is None
