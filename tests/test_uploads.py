from __future__ import annotations

import os
import sqlite3

from ComfyReel.api import db, upload_store

ALICE = {"comfy-user": "alice"}


def _u(src: str, project: str = "p1", kind: str = "image", created: int = 1) -> dict:
    return {"src": src, "kind": kind, "name": src.strip("/"), "project": project, "created": created}


async def _entries(response):
    assert response.status == 200
    return [(e["src"], e["project"]) for e in (await response.json())["entries"]]


async def test_uploads_list_newest_first_and_an_upload_again_moves_up(bot_client):
    assert await _entries(await bot_client.post("/comfyreel/uploads", json={"items": [_u("/a.png"), _u("/b.mp4", kind="video")]})) == [("/b.mp4", "p1"), ("/a.png", "p1")]
    again = await bot_client.post("/comfyreel/uploads", json={"items": [_u("/a.png"), _u("/a.png", project="p2")]})
    assert await _entries(again) == [("/a.png", "p2"), ("/a.png", "p1"), ("/b.mp4", "p1")]
    listed = (await (await bot_client.get("/comfyreel/uploads")).json())["entries"]
    assert listed[-1] == _u("/b.mp4", kind="video")
    assert await _entries(await bot_client.get("/comfyreel/uploads", headers=ALICE)) == []


async def test_removing_an_upload_drops_the_record_of_that_project_only(bot_client):
    await bot_client.post("/comfyreel/uploads", json={"items": [_u("/a.png"), _u("/a.png", project="p2"), _u("/c.png")]})
    removed = await bot_client.delete("/comfyreel/uploads", json={"items": [{"src": "/a.png", "project": "p1"}, {"src": "/c.png", "project": "p1"}]})
    assert await _entries(removed) == [("/a.png", "p2")]


async def test_uploads_keep_the_newest(bot_client, monkeypatch):
    monkeypatch.setattr(upload_store, "MAX", 2)
    for n in range(4):
        await bot_client.post("/comfyreel/uploads", json={"items": [_u(f"/{n}.png")]})
    assert [e["src"] for e in upload_store.list_uploads("default")] == ["/3.png", "/2.png"]


async def test_bad_upload_bodies_are_rejected(bot_client):
    assert (await bot_client.post("/comfyreel/uploads", json={"items": [{"src": "/a.png", "kind": "text", "created": 1}]})).status == 400
    assert (await bot_client.post("/comfyreel/uploads", json={"items": [{"src": "", "kind": "image", "created": 1}]})).status == 400
    assert (await bot_client.post("/comfyreel/uploads", json={"items": "x"})).status == 400
    assert (await bot_client.delete("/comfyreel/uploads", json={"items": [{"project": "p1"}]})).status == 400


def test_a_database_from_before_the_upload_table_gains_it():
    path = db.app_path("data.db")
    os.makedirs(os.path.dirname(path))
    old = sqlite3.connect(path)
    old.execute("CREATE TABLE comfyreel_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, user VARCHAR NOT NULL, pos INTEGER NOT NULL, src VARCHAR NOT NULL,"
                " kind VARCHAR NOT NULL, name VARCHAR NOT NULL, prompt TEXT NOT NULL, project VARCHAR NOT NULL, node VARCHAR NOT NULL, created INTEGER NOT NULL,"
                " rating INTEGER, removed BOOLEAN NOT NULL)")
    old.execute("CREATE TABLE comfyreel_subjects (user VARCHAR NOT NULL, id VARCHAR NOT NULL, pos INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,"
                " updated INTEGER NOT NULL, kind VARCHAR, folder VARCHAR, PRIMARY KEY (user, id))")
    old.commit()
    old.close()

    upload_store.add_uploads("default", [_u("/a.png")])
    assert upload_store.list_uploads("default") == [_u("/a.png")]
    db._engines.pop(path).dispose()
