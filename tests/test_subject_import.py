from __future__ import annotations

import os
import sqlite3

from ComfyReel.api import db

ALICE = {"comfy-user": "alice"}
FOLDERS = {"character": "角色", "scene": "场景", "prop": "物品", "effect": "特效", "other": "其它"}
TAGS = {"character": "角色", "scene": "场景", "prop": "物品", "style": "风格", "audio": "音效", "other": "其它"}


async def _folder(client, name, scope="subjects", **place):
    return (await (await client.post("/comfyreel/folders", json={"scope": scope, "name": name, **place})).json())["id"]


async def _import(client, headers=None):
    res = await client.post("/comfyreel/media-assets/import-subjects", json={"folders": FOLDERS, "tags": TAGS}, headers=headers)
    assert res.status == 200
    return (await res.json())["moved"]


async def _items(client, kind, headers=None):
    return (await (await client.get(f"/comfyreel/{kind}", headers=headers)).json())["items"]


async def _asset_folders(client):
    by_id = {f["id"]: f for f in (await (await client.get("/comfyreel/folders?scope=assets")).json())["folders"]}

    def path(f):
        return (path(by_id[f["parent"]]) + "/" if f["parent"] else "") + f["name"]
    return by_id, {path(f): f["id"] for f in by_id.values()}


async def test_subjects_that_are_not_characters_become_media_assets_once(bot_client):
    heroes = await _folder(bot_client, "Heroes", root="character")
    foxes = await _folder(bot_client, "Foxes", parent=heroes)
    kits = await _folder(bot_client, "Kits", parent=foxes)
    sets = await _folder(bot_client, "Sets", root="scene")
    loose = await _folder(bot_client, "Loose")
    inner = await _folder(bot_client, "Inner", parent=loose)
    await _folder(bot_client, "Empty", root="prop")
    scenes = await _folder(bot_client, "场景", scope="assets")
    await bot_client.put("/comfyreel/prefs/media-asset-tags", json={"value": ["night"]})
    await bot_client.post("/comfyreel/subjects", json={"items": [
        {"id": "c1", "name": "Fox", "kind": "character", "image": "/fox.png", "folder": kits, "tags": ["hero"], "created": 1},
        {"id": "s1", "name": "Street", "kind": "scene", "image": "/street.png", "description": "wet street", "tags": ["night", "场景", "scene"], "created": 2},
        {"id": "p1", "name": "Lamp", "kind": "prop", "image": "/lamp.png", "video": "/lamp.mp4", "angles": ["/l2.png", "/l3.png"], "description": "a lamp",
         "folder": kits, "tags": ["warm"], "created": 3},
        {"id": "e1", "name": "Spark", "kind": "effect", "image": "/spark.png", "created": 4},
        {"id": "o1", "name": "Map", "kind": "other", "image": "/map.png", "folder": inner, "tags": ["warm", "old"], "created": 5},
        {"id": "n1", "name": "Note", "kind": "none", "image": "/note.png", "created": 6},
        {"id": "x1", "name": "Hall", "kind": "scene", "image": "/hall.png", "folder": sets, "created": 7},
    ]})
    await bot_client.post("/comfyreel/subjects", json={"items": [{"id": "a1", "name": "Hers", "kind": "prop", "image": "/hers.png", "created": 8}]}, headers=ALICE)

    assert await _import(bot_client) == 6

    assert await _items(bot_client, "subjects") == [{"id": "c1", "name": "Fox", "kind": "character", "image": "/fox.png", "folder": kits, "tags": ["hero"], "created": 1}]
    by_id, paths = await _asset_folders(bot_client)
    assert set(paths) == {"场景", "场景/Sets", "特效", "角色", "角色/Heroes", "角色/Heroes/Foxes", "Loose", "Loose/Inner"}
    assert paths["场景"] == scenes
    assets = {a["id"]: a for a in await _items(bot_client, "media-assets")}
    assert [a for a in assets] == ["s1", "p1", "e1", "o1", "n1", "x1"]
    added = assets["p1"]["items"][0]["addedAt"]
    assert assets["p1"] == {
        "id": "p1", "name": "Lamp", "type": "prop", "cover": "/lamp.png", "tags": ["warm"], "created": 3, "folder": paths["角色/Heroes/Foxes"],
        "items": [
            {"type": "video", "data": {"name": "Lamp", "prompt": "a lamp", "outputs": ["/lamp.mp4"]}, "addedAt": added},
            {"type": "image", "data": {"name": "Lamp 2", "outputs": ["/l2.png"]}, "addedAt": added},
            {"type": "image", "data": {"name": "Lamp 3", "outputs": ["/l3.png"]}, "addedAt": added},
        ],
    }
    assert assets["s1"]["type"] == "scene" and assets["s1"]["tags"] == ["night", "scene"] and assets["s1"]["folder"] == scenes
    assert assets["s1"]["items"] == [{"type": "image", "data": {"name": "Street", "prompt": "wet street", "outputs": ["/street.png"]}, "addedAt": added}]
    assert (assets["e1"]["type"], assets["e1"]["folder"]) == ("other", paths["特效"])
    assert (assets["o1"]["type"], assets["o1"]["folder"], assets["o1"]["tags"]) == ("other", paths["Loose/Inner"], ["warm", "old"])
    assert "folder" not in assets["n1"] and "tags" not in assets["n1"]
    assert assets["x1"]["folder"] == paths["场景/Sets"]
    assert by_id[paths["场景/Sets"]]["parent"] == scenes
    tags = (await (await bot_client.get("/comfyreel/prefs/media-asset-tags")).json())["value"]
    assert tags == ["night", "warm", "old"]
    assert (await (await bot_client.get("/comfyreel/prefs/subjects-to-assets")).json())["value"] is True
    assert [f["name"] for f in (await (await bot_client.get("/comfyreel/folders?scope=subjects")).json())["folders"]] == ["Heroes", "Foxes", "Kits", "Sets", "Loose", "Inner", "Empty"]

    copy = sqlite3.connect(db.app_path("data.db") + ".before-assets")
    assert copy.execute("SELECT count(*) FROM comfyreel_subjects WHERE user = 'default'").fetchone()[0] == 7
    assert copy.execute("SELECT count(*) FROM comfyreel_assets").fetchone()[0] == 0
    copy.close()

    await bot_client.post("/comfyreel/subjects", json={"items": [{"id": "s2", "name": "Later", "kind": "scene", "image": "/later.png", "created": 9}]})
    assert await _import(bot_client) == 0
    assert [s["id"] for s in await _items(bot_client, "subjects")] == ["s2", "c1"]
    assert len(await _items(bot_client, "media-assets")) == 6
    assert len((await _asset_folders(bot_client))[1]) == 8

    assert await _items(bot_client, "subjects", ALICE) == [{"id": "a1", "name": "Hers", "kind": "prop", "image": "/hers.png", "created": 8}]
    assert await _import(bot_client, ALICE) == 1
    assert [(a["id"], a["type"]) for a in await _items(bot_client, "media-assets", ALICE)] == [("a1", "prop")]
    assert len(await _items(bot_client, "media-assets")) == 6

    await bot_client.put("/comfyreel/prefs/subjects-to-assets", json={"value": None})
    assert await _import(bot_client) == 1
    assert [a["id"] for a in await _items(bot_client, "media-assets")][0] == "s2"
    assert (await _asset_folders(bot_client))[1]["场景"] == scenes


async def test_a_user_without_subjects_to_convert_gets_no_copy(bot_client):
    await bot_client.post("/comfyreel/subjects", json={"items": [{"id": "c1", "name": "Fox", "kind": "character", "image": "/fox.png", "created": 1}]})
    assert await _import(bot_client) == 0
    assert not os.path.exists(db.app_path("data.db") + ".before-assets")
    assert [s["id"] for s in await _items(bot_client, "subjects")] == ["c1"]
    assert (await (await bot_client.get("/comfyreel/folders?scope=assets")).json())["folders"] == []


async def test_bad_import_requests(bot_client):
    assert (await bot_client.post("/comfyreel/media-assets/import-subjects", json={"folders": FOLDERS})).status == 400
    assert (await bot_client.post("/comfyreel/media-assets/import-subjects", json={"folders": {"scene": 3}, "tags": TAGS})).status == 400
