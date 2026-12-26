"""Series support in Backlot state: whitelist, series page data, library fields."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from backlot import state as state_mod

OM_ROOT = Path(__file__).resolve().parents[2]


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


@pytest.fixture
def fake_tree(tmp_path, monkeypatch):
    root = tmp_path
    series = root / "projects" / "show"
    _write_json(series / "series.json", {
        "title": "Show",
        "bible": "BIBLE.md",
        "sets": "sets",
        "props": "props",
        "subprojects": [
            {"project_id": "ep1", "kind": "episode", "episode": "e1"},
            {"project_id": "gone", "kind": "reel"},
        ],
    })
    (series / "BIBLE.md").write_text("bible", encoding="utf-8")
    _write_json(series / "cast.json", {
        "kid": {
            "fig": "remotion-composer/public/art/kid",
            "noun": "kid",
            "voice": {"ref": "remotion-composer/public/art/kid.wav", "text": "hi"},
        },
        "ghost": {"fig": None, "noun": "ghost"},
    })
    (root / "remotion-composer" / "public" / "art").mkdir(parents=True)
    (root / "remotion-composer" / "public" / "art" / "kid_head.png").write_bytes(b"png")
    (root / "remotion-composer" / "public" / "art" / "kid_body.png").write_bytes(b"png")
    (root / "remotion-composer" / "public" / "art" / "kid.wav").write_bytes(b"wav")
    (series / "sets" / "park").mkdir(parents=True)
    (series / "sets" / "park" / "a.png").write_bytes(b"x")
    (series / "sets" / "park" / "check_x.png").write_bytes(b"x")
    (series / "sets" / "_cache").mkdir(parents=True)
    (series / "sets" / "_cache" / "z.png").write_bytes(b"x")
    (series / "props" / "key").mkdir(parents=True)
    _write_json(root / "projects" / "ep1" / "project.json", {
        "project_id": "ep1",
        "title": "Ep 1",
        "series": "show",
        "kind": "episode",
        "episode": "e1",
    })
    _write_json(root / "projects" / "ep2" / "project.json", {
        "project_id": "ep2",
        "title": "Ep 2",
        "archived": True,
    })
    monkeypatch.setattr(state_mod, "PROJECTS_DIR", root / "projects")
    return root


def test_series_files_whitelist(fake_tree):
    files = state_mod.series_files(fake_tree / "projects" / "show")
    assert set(files) == {"cast/kid/picture", "cast/kid/voice", "cast/kid/body"}
    assert files["cast/kid/picture"] == fake_tree / "remotion-composer" / "public" / "art" / "kid_head.png"
    assert files["cast/kid/voice"] == fake_tree / "remotion-composer" / "public" / "art" / "kid.wav"


def test_load_series_state_shape(fake_tree):
    data = state_mod.load_series_state(fake_tree / "projects" / "show")
    assert data["title"] == "Show"
    assert data["bible"] == "BIBLE.md"
    assert [c["id"] for c in data["cast"]] == ["kid", "ghost"]
    kid, ghost = data["cast"]
    assert kid["picture"] == "cast/kid/picture"
    assert kid["voice"] == "cast/kid/voice"
    assert kid["voice_text"] == "hi"
    assert kid["layers"] == ["cast/kid/picture", "cast/kid/body"]
    assert ghost["picture"] is None
    assert ghost["voice"] is None
    assert ghost["layers"] == []
    assert data["sets"] == [{"name": "park", "preview": "sets/park/a.png"}]
    assert data["props"] == [{"name": "key", "preview": None}]
    ep = data["episodes"][0]
    assert ep["project_id"] == "ep1"
    assert ep["series"] == "show"
    assert ep["kind"] == "episode"
    assert ep["episode"] == "e1"
    assert data["episodes"][1] == {
        "project_id": "gone",
        "kind": "reel",
        "episode": None,
        "missing": True,
    }


def test_no_series_json_raises(tmp_path):
    with pytest.raises(FileNotFoundError):
        state_mod.load_series_state(tmp_path)


def test_list_projects_has_series_fields(fake_tree):
    by_id = {p["project_id"]: p for p in state_mod.list_projects(fake_tree / "projects")}
    assert by_id["ep1"]["series"] == "show"
    assert by_id["ep1"]["kind"] == "episode"
    assert by_id["ep1"]["archived"] is False
    assert by_id["ep2"]["archived"] is True


def test_real_series_loads():
    series = OM_ROOT / "projects" / "brothers-forever-series"
    if not (series / "series.json").is_file():
        pytest.skip("brothers-forever-series not present")
    data = state_mod.load_series_state(series)
    cast = {c["id"]: c for c in data["cast"]}
    assert "siddhant" in cast and "parth" in cast
    assert cast["siddhant"]["picture"] is not None
    assert cast["parth"]["picture"] is not None
    ids = [e["project_id"] for e in data["episodes"]]
    assert "brothers-forever-s01e02" in ids


# ---- Backlot server routes (task 4) -------------------------------------

from fastapi.testclient import TestClient  # noqa: E402

from backlot import server as server_mod  # noqa: E402


@pytest.fixture
def series_client(fake_tree, monkeypatch):
    async def no_watch():
        return None

    monkeypatch.setattr(server_mod, "PROJECTS_DIR", fake_tree / "projects")
    monkeypatch.setattr(server_mod, "_watch_projects", no_watch)
    with TestClient(server_mod.create_app(), base_url="http://127.0.0.1:4750") as c:
        yield c


def test_series_state_endpoint(series_client):
    r = series_client.get("/api/series/show/state")
    assert r.status_code == 200
    data = r.json()
    assert data["title"] == "Show"
    assert [c["id"] for c in data["cast"]] == ["kid", "ghost"]


def test_series_state_404_for_plain_project(series_client):
    r = series_client.get("/api/series/ep2/state")
    assert r.status_code == 404


def test_series_file_serves_whitelisted(series_client, fake_tree):
    r = series_client.get("/api/series/show/file/cast/kid/picture")
    assert r.status_code == 200
    assert r.content == (fake_tree / "remotion-composer" / "public" / "art" / "kid_head.png").read_bytes()
    r = series_client.get("/api/series/show/file/cast/kid/voice")
    assert r.status_code == 200
    assert r.content == (fake_tree / "remotion-composer" / "public" / "art" / "kid.wav").read_bytes()


def test_series_file_rejects_unlisted(series_client):
    assert series_client.get("/api/series/show/file/cast/ghost/picture").status_code == 404
    assert series_client.get("/api/series/show/file/..%2F..%2Fetc%2Fpasswd").status_code in (400, 404)
    assert series_client.get("/api/series/show/file/BIBLE.md").status_code == 404


def test_series_page_route(fake_tree, monkeypatch, tmp_path):
    ui = tmp_path / "ui"
    ui.mkdir()
    (ui / "series.html").write_text("<html>series</html>", encoding="utf-8")
    (ui / "board.css").write_text("", encoding="utf-8")
    monkeypatch.setattr(server_mod, "UI_DIR", ui)
    monkeypatch.setattr(server_mod, "PROJECTS_DIR", fake_tree / "projects")

    async def no_watch():
        return None

    monkeypatch.setattr(server_mod, "_watch_projects", no_watch)
    with TestClient(server_mod.create_app(), base_url="http://127.0.0.1:4750") as c:
        r = c.get("/s/show")
        assert r.status_code == 200
        assert "series" in r.text
        assert c.get("/s/nope").status_code == 404


def test_series_files_stay_inside_asset_roots(tmp_path):
    root = tmp_path
    series = root / "projects" / "show"
    (root / "secret").mkdir()
    (root / "secret" / "x_head.png").write_bytes(b"png")
    (root / "secret" / "key.wav").write_bytes(b"wav")
    (root / "projects" / "ep" ).mkdir(parents=True)
    (root / "projects" / "ep" / "notes.txt").write_text("hi")
    _write_json(series / "cast.json", {
        "a": {"fig": "secret/x", "voice": {"ref": "secret/key.wav"}},            # outside asset roots
        "b": {"fig": "projects/../secret/x", "voice": {"ref": str(root / "secret" / "key.wav")}},  # traversal, absolute
        "c": {"voice": {"ref": "projects/ep/notes.txt"}},                          # inside, but not audio
    })
    assert state_mod.series_files(series) == {}


def test_series_gallery_and_episodes_stay_inside(tmp_path):
    root = tmp_path
    series = root / "projects" / "show"
    (root / "projects" / "other" / "x").mkdir(parents=True)
    _write_json(series / "series.json", {
        "title": "Show", "sets": "../other", "props": "../../projects/other",
        "subprojects": [{"project_id": "../other"}, {"project_id": ".hidden"}, {"nope": 1}],
    })
    data = state_mod.load_series_state(series)
    assert data["sets"] == [] and data["props"] == []
    assert [e.get("missing") for e in data["episodes"]] == [True, True]
