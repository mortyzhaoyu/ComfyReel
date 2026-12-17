from __future__ import annotations

import json
import os
import sqlite3

from ComfyReel.api import db, folder_store, item_store

ALICE = {"comfy-user": "alice"}


async def _add(client, name, headers=None, **place):
    res = await client.post("/comfyreel/folders", json={"scope": "subjects", "name": name, **place}, headers=headers)
    assert res.status == 200
    return (await res.json())["id"]


def _bare(folder):
    assert isinstance(folder.pop("created"), int)
    return folder


async def _folders(client, headers=None, scope="subjects"):
    return [_bare(f) for f in (await (await client.get(f"/comfyreel/folders?scope={scope}", headers=headers)).json())["folders"]]


async def _subjects(client):
    return {s["id"]: s for s in (await (await client.get("/comfyreel/subjects")).json())["items"]}


async def test_folders_are_listed_in_the_order_made_and_kept_apart_by_user(bot_client):
    heroes = await _add(bot_client, "Heroes", root="character")
    foxes = await _add(bot_client, "Foxes", parent=heroes, root="ignored")
    loose = await _add(bot_client, "Loose")
    await _add(bot_client, "Hers", headers=ALICE)
    assert await _folders(bot_client) == [
        {"id": heroes, "name": "Heroes", "root": "character", "parent": None, "cover": None},
        {"id": foxes, "name": "Foxes", "root": None, "parent": heroes, "cover": None},
        {"id": loose, "name": "Loose", "root": None, "parent": None, "cover": None},
    ]
    assert [f["name"] for f in await _folders(bot_client, ALICE)] == ["Hers"]
    assert (await bot_client.patch(f"/comfyreel/folders/{heroes}", json={"name": "x"}, headers=ALICE)).status == 404


async def test_rename_and_move(bot_client):
    heroes = await _add(bot_client, "Heroes", root="character")
    foxes = await _add(bot_client, "Foxes", parent=heroes)
    kits = await _add(bot_client, "Kits", parent=foxes)
    assert (await (await bot_client.patch(f"/comfyreel/folders/{foxes}", json={"name": "Fennecs"})).json())["name"] == "Fennecs"
    assert (await bot_client.patch(f"/comfyreel/folders/{heroes}", json={"parent": kits})).status == 400
    assert (await bot_client.patch(f"/comfyreel/folders/{heroes}", json={"parent": heroes})).status == 400
    assert (await bot_client.patch(f"/comfyreel/folders/{kits}", json={"parent": "nope"})).status == 404
    assert _bare(await (await bot_client.patch(f"/comfyreel/folders/{kits}", json={"root": "scene", "parent": None})).json()) == {"id": kits, "name": "Kits", "root": "scene", "parent": None, "cover": None}
    assert (await (await bot_client.patch(f"/comfyreel/folders/{kits}", json={"parent": heroes})).json())["root"] is None


async def test_deleting_a_folder_moves_what_it_holds_up(bot_client):
    heroes = await _add(bot_client, "Heroes", root="character")
    foxes = await _add(bot_client, "Foxes", parent=heroes)
    kits = await _add(bot_client, "Kits", parent=foxes)
    await bot_client.post("/comfyreel/subjects", json={"items": [
        {"id": "a", "name": "A", "kind": "scene", "folder": heroes},
        {"id": "b", "name": "B", "kind": "prop", "folder": foxes},
        {"id": "c", "name": "C", "kind": "prop"},
    ]})
    assert (await bot_client.delete(f"/comfyreel/folders/{foxes}")).status == 200
    assert [(f["id"], f["parent"]) for f in await _folders(bot_client)] == [(heroes, None), (kits, heroes)]
    assert (await _subjects(bot_client))["b"] == {"id": "b", "name": "B", "kind": "prop", "folder": heroes}
    assert (await bot_client.delete(f"/comfyreel/folders/{heroes}")).status == 200
    assert await _folders(bot_client) == [{"id": kits, "name": "Kits", "root": "character", "parent": None, "cover": None}]
    subjects = await _subjects(bot_client)
    assert subjects["a"] == {"id": "a", "name": "A", "kind": "character"}
    assert subjects["b"] == {"id": "b", "name": "B", "kind": "character"}
    assert subjects["c"] == {"id": "c", "name": "C", "kind": "prop"}
    assert (await bot_client.delete("/comfyreel/folders/nope")).status == 200


async def test_asset_folders_have_no_roots_and_take_what_they_hold_with_them(bot_client):
    async def add(name, **place):
        return (await (await bot_client.post("/comfyreel/folders", json={"scope": "assets", "name": name, **place})).json())["id"]

    shots = await add("Shots", root="character")
    wide = await add("Wide", parent=shots)
    close = await add("Close", parent=wide)
    other = await add("Other")
    await _add(bot_client, "Heroes", root="character")
    assert (await _folders(bot_client, scope="assets"))[:2] == [
        {"id": shots, "name": "Shots", "root": None, "parent": None, "cover": None},
        {"id": wide, "name": "Wide", "root": None, "parent": shots, "cover": None},
    ]
    assert (await (await bot_client.patch(f"/comfyreel/folders/{wide}", json={"root": "scene", "parent": None})).json())["root"] is None
    await bot_client.patch(f"/comfyreel/folders/{wide}", json={"parent": shots})
    await bot_client.post("/comfyreel/media-assets", json={"items": [
        {"id": "a", "name": "A", "folder": close}, {"id": "b", "name": "B", "folder": shots}, {"id": "c", "name": "C", "folder": other}, {"id": "d", "name": "D"},
    ]})
    assert (await bot_client.delete(f"/comfyreel/folders/{shots}")).status == 200
    assert [f["id"] for f in await _folders(bot_client, scope="assets")] == [other]
    assert (await (await bot_client.get("/comfyreel/media-assets")).json())["items"] == [{"id": "c", "name": "C", "folder": other}, {"id": "d", "name": "D"}]
    assert [f["name"] for f in await _folders(bot_client)] == ["Heroes"]


async def test_a_folder_icon_is_set_and_cleared(bot_client):
    fid = (await (await bot_client.post("/comfyreel/folders", json={"scope": "assets", "name": "Props"})).json())["id"]
    assert (await (await bot_client.patch(f"/comfyreel/folders/{fid}", json={"cover": "popcorn"})).json())["cover"] == "popcorn"
    assert (await _folders(bot_client, scope="assets"))[0]["cover"] == "popcorn"
    assert (await (await bot_client.patch(f"/comfyreel/folders/{fid}", json={"cover": None})).json())["cover"] is None
    assert (await bot_client.patch(f"/comfyreel/folders/{fid}", json={"cover": 3})).status == 400
    assert (await bot_client.patch("/comfyreel/folders/nope", json={"cover": "cloud"})).status == 404


def test_a_database_from_before_the_folder_cover_gains_it():
    path = db.app_path("data.db")
    os.makedirs(os.path.dirname(path))
    old = sqlite3.connect(path)
    old.execute("CREATE TABLE comfyreel_subjects (user VARCHAR NOT NULL, id VARCHAR NOT NULL, pos INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,"
                " updated INTEGER NOT NULL, kind VARCHAR, folder VARCHAR, PRIMARY KEY (user, id))")
    old.execute("CREATE TABLE comfyreel_folders (user VARCHAR NOT NULL, id VARCHAR NOT NULL, scope VARCHAR NOT NULL, root VARCHAR, parent VARCHAR, name VARCHAR NOT NULL,"
                " pos INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user, id))")
    old.execute("INSERT INTO comfyreel_folders VALUES ('default', 'f1', 'assets', NULL, NULL, 'Props', 1, 5, 6)")
    old.commit()
    old.close()

    assert folder_store.list_folders("default", "assets") == [{"id": "f1", "name": "Props", "root": None, "parent": None, "cover": None, "created": 5}]
    assert folder_store.set_cover("default", "f1", "cloud")["cover"] == "cloud"
    db._engines.pop(path).dispose()


def test_a_database_from_before_the_asset_table_gains_it():
    path = db.app_path("data.db")
    os.makedirs(os.path.dirname(path))
    old = sqlite3.connect(path)
    old.execute("CREATE TABLE comfyreel_subjects (user VARCHAR NOT NULL, id VARCHAR NOT NULL, pos INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,"
                " updated INTEGER NOT NULL, kind VARCHAR, folder VARCHAR, PRIMARY KEY (user, id))")
    old.close()

    item_store.put_items("default", "media-assets", [{"id": "a", "name": "A", "folder": "f1"}])
    assert item_store.list_items("default", "media-assets") == [{"id": "a", "name": "A", "folder": "f1"}]
    db._engines.pop(path).dispose()


async def test_bad_requests(bot_client):
    assert (await bot_client.get("/comfyreel/folders")).status == 400
    assert (await bot_client.get("/comfyreel/folders?scope=nothing")).status == 400
    assert (await bot_client.post("/comfyreel/folders", json={"scope": "subjects"})).status == 400
    assert (await bot_client.post("/comfyreel/folders", json={"scope": "subjects", "name": "x", "parent": 3})).status == 400
    assert (await bot_client.post("/comfyreel/folders", json={"scope": "subjects", "name": "x", "parent": "nope"})).status == 404


def test_a_database_from_before_the_folder_table_is_migrated_once():
    path = db.app_path("data.db")
    os.makedirs(os.path.dirname(path))
    old = sqlite3.connect(path)
    for table in ("comfyreel_subjects", "comfyreel_asset_folders"):
        old.execute(f"CREATE TABLE {table} (user VARCHAR NOT NULL, id VARCHAR NOT NULL, pos INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user, id))")
    folders = [("default", {"id": "kits", "name": "Kits", "parent": "foxes"}), ("default", {"id": "foxes", "name": "Foxes", "parent": "character"}),
               ("default", {"id": "loose", "name": "Loose"}), ("alice", {"id": "foxes", "name": "Hers", "parent": "scene"})]
    subjects = [("default", {"id": "a", "name": "A", "kind": "character", "folder": "kits"}), ("default", {"id": "b", "name": "B", "kind": "prop", "folder": "gone"}),
                ("alice", {"id": "a", "name": "Hers", "kind": "scene", "folder": "kits"})]
    for table, rows in (("comfyreel_asset_folders", folders), ("comfyreel_subjects", subjects)):
        old.executemany(f"INSERT INTO {table} VALUES (?, ?, ?, ?, 5, 6)", [(user, item["id"], pos, json.dumps(item)) for pos, (user, item) in enumerate(rows, 1)])
    old.commit()
    old.close()

    assert [_bare(f) for f in folder_store.list_folders("default", "subjects")] == [
        {"id": "kits", "name": "Kits", "root": None, "parent": "foxes", "cover": None},
        {"id": "foxes", "name": "Foxes", "root": "character", "parent": None, "cover": None},
        {"id": "loose", "name": "Loose", "root": None, "parent": None, "cover": None},
    ]
    assert [_bare(f) for f in folder_store.list_folders("alice", "subjects")] == [{"id": "foxes", "name": "Hers", "root": "scene", "parent": None, "cover": None}]
    assert item_store.list_items("default", "subjects") == [{"id": "b", "name": "B", "kind": "prop"}, {"id": "a", "name": "A", "kind": "character", "folder": "kits"}]
    assert item_store.list_items("alice", "subjects") == [{"id": "a", "name": "Hers", "kind": "scene"}]

    copy = sqlite3.connect(path + ".before-folders")
    assert copy.execute("SELECT count(*) FROM comfyreel_asset_folders").fetchone()[0] == 4
    assert "folder" not in {r[1] for r in copy.execute("PRAGMA table_info(comfyreel_subjects)")}
    copy.close()

    folder_store.delete_folder("default", "loose")
    db._engines.pop(path).dispose()
    assert [f["id"] for f in folder_store.list_folders("default", "subjects")] == ["kits", "foxes"]
