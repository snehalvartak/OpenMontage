"""Studio routes in Backlot: shot list, take/retake job runner, use, page route.

Uses a fake adapter CLI only; the real studio_cli.py is never invoked here.
"""

from __future__ import annotations

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backlot import server as server_mod

FAKE_CLI = '''
import json, sys, time
argv = sys.argv
cmd = argv[2]
if cmd == "list":
    print(json.dumps({"episode": argv[1], "scenes": []}))
elif cmd == "take":
    import subprocess
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(3)"])  # like a render
    open("take_child.pid", "w").write(str(child.pid))
    time.sleep(1.5)
    print(json.dumps({"n": 1, "mp4": "studio/x/take_001.mp4", "status": "ok 1s"}))
elif cmd == "use":
    time.sleep(0.5)
    print(json.dumps({"used": int(argv[5])}))
else:
    print(json.dumps({"error": "boom"}))
    sys.exit(1)
'''


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")


@pytest.fixture
def studio_root(tmp_path, monkeypatch):
    root = tmp_path
    _write_json(root / "projects" / "show" / "series.json",
                {"title": "Show", "studio_cli": "projects/show/scripts/studio_cli.py"})
    _write_json(root / "projects" / "ep1" / "project.json",
                {"project_id": "ep1", "series": "show", "episode": "e1"})
    _write_json(root / "projects" / "plain" / "project.json", {"project_id": "plain"})
    (root / "projects" / "show" / "scripts").mkdir()
    (root / "projects" / "show" / "scripts" / "studio_cli.py").write_text(FAKE_CLI, encoding="utf-8")
    (root / "fake_cli.py").write_text(FAKE_CLI, encoding="utf-8")  # outside projects/: never run

    async def no_watch():
        return None

    monkeypatch.setattr(server_mod, "PROJECTS_DIR", root / "projects")
    monkeypatch.setattr(server_mod, "_watch_projects", no_watch)
    monkeypatch.setattr(server_mod, "_JOB", None)
    monkeypatch.setattr(server_mod, "_USE_RUNNING", False)
    return root


@pytest.fixture
def client(studio_root):
    with TestClient(server_mod.create_app(), base_url="http://127.0.0.1:4750") as c:
        yield c


def test_shots_lists_via_adapter(client):
    r = client.get("/api/studio/ep1/shots")
    assert r.status_code == 200
    assert r.json()["episode"] == "e1"


def test_shots_404_without_series(client):
    assert client.get("/api/studio/plain/shots").status_code == 404


def test_job_take_runs_once(client, studio_root):
    r = client.post("/api/studio/ep1/jobs", json={"action": "take", "scene": "s1", "sid": "a"})
    assert r.status_code == 200
    jid = r.json()["job"]
    assert client.post("/api/studio/ep1/jobs",
                       json={"action": "take", "scene": "s1", "sid": "a"}).status_code == 409

    state = {}
    deadline = time.time() + 10
    while time.time() < deadline:
        state = client.get("/api/studio/job").json()
        if not state["running"]:
            break
        time.sleep(0.2)
    assert state["running"] is False
    assert state["job"] == jid
    assert state["returncode"] == 0
    assert state["result"]["status"] == "ok 1s"
    out = studio_root / "projects" / "ep1" / "studio" / "jobs" / f"{jid}.out"
    assert out.is_file()


def test_job_use_is_sync(client):
    r = client.post("/api/studio/ep1/jobs", json={"action": "use", "scene": "s1", "sid": "a", "n": 3})
    assert r.status_code == 200
    assert r.json() == {"used": 3}


def test_job_validation(client):
    url = "/api/studio/ep1/jobs"
    assert client.post(url, json={"action": "take", "scene": "s1", "sid": "../x"}).status_code == 400
    assert client.post(url, json={"action": "rm", "scene": "s1", "sid": "a"}).status_code == 400
    assert client.post(url, json={"action": "retake", "scene": "s1", "sid": "a",
                                  "n": 1, "t0": 5, "t1": 5}).status_code == 400
    assert client.post(url, json={"action": "take", "scene": "s1", "sid": "a",
                                  "overrides": "nope"}).status_code == 400


def test_studio_page_route(studio_root, monkeypatch, tmp_path):
    ui = tmp_path / "ui"
    ui.mkdir()
    (ui / "studio.html").write_text("<html>studio</html>", encoding="utf-8")
    (ui / "board.css").write_text("", encoding="utf-8")
    monkeypatch.setattr(server_mod, "UI_DIR", ui)
    with TestClient(server_mod.create_app(), base_url="http://127.0.0.1:4750") as c:
        r = c.get("/studio/ep1")
        assert r.status_code == 200
        assert "studio" in r.text
        assert c.get("/studio/nope").status_code == 404


def test_concurrent_use_gets_409(client):
    body = {"action": "use", "scene": "s1", "sid": "a", "n": 1}
    with ThreadPoolExecutor(2) as pool:
        codes = sorted(pool.map(lambda _: client.post("/api/studio/ep1/jobs", json=body).status_code, range(2)))
    assert codes == [200, 409]


@pytest.mark.parametrize("cli", ["fake_cli.py", "projects/show/scripts/../../../fake_cli.py",
                                 "projects/show/series.json"])
def test_adapter_must_be_studio_cli_inside_projects(client, studio_root, cli):
    _write_json(studio_root / "projects" / "show" / "series.json", {"title": "Show", "studio_cli": cli})
    assert client.get("/api/studio/ep1/shots").status_code == 404


def test_stuck_job_is_killed_after_timeout(client, monkeypatch):
    monkeypatch.setattr(server_mod, "_JOB_TIMEOUT_S", 0.3)
    jid = client.post("/api/studio/ep1/jobs", json={"action": "take", "scene": "s1", "sid": "a"}).json()["job"]
    time.sleep(0.5)
    state = client.get("/api/studio/job").json()
    assert state["job"] == jid and state["running"] is False and state["timed_out"] is True
    # the slot is free again
    assert client.post("/api/studio/ep1/jobs", json={"action": "take", "scene": "s1", "sid": "a"}).status_code == 200


def test_watchdog_kills_a_stuck_job_and_its_children_without_polling(client, studio_root, monkeypatch):
    monkeypatch.setattr(server_mod, "_JOB_TIMEOUT_S", 0.5)
    assert client.post("/api/studio/ep1/jobs", json={"action": "take", "scene": "s1", "sid": "a"}).status_code == 200
    time.sleep(1.0)  # no GET /api/studio/job in between
    job = server_mod._JOB
    assert job["proc"].poll() is not None and job["timed_out"] is True
    child = int((studio_root / "take_child.pid").read_text())
    deadline = time.time() + 3
    while time.time() < deadline:
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            break
        time.sleep(0.1)
    else:
        raise AssertionError("the render child outlived the timeout")
