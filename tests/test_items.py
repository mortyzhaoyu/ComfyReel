from __future__ import annotations

import pytest

from ComfyReel.api import item_store

ALICE = {"comfy-user": "alice"}


async def _list(client, kind, headers=None):
    return (await (await client.get(f"/comfyreel/{kind}", headers=headers)).json())["items"]


async def _put(client, kind, *items, headers=None):
    return await client.post(f"/comfyreel/{kind}", json={"items": list(items)}, headers=headers)


async def test_newest_first_lists_put_new_items_on_top_in_the_given_order(bot_client):
    await _put(bot_client, "subjects", {"id": "old", "name": "Old"})
    await _put(bot_client, "subjects", {"id": "a", "name": "A"}, {"id": "b", "name": "B"})
    assert [s["id"] for s in await _list(bot_client, "subjects")] == ["a", "b", "old"]
    await _put(bot_client, "subjects", {"id": "old", "name": "Renamed", "states": [{"id": "s1"}]})
    listed = await _list(bot_client, "subjects")
    assert [s["id"] for s in listed] == ["a", "b", "old"]
    assert listed[2] == {"id": "old", "name": "Renamed", "states": [{"id": "s1"}]}


async def test_oldest_first_lists_append_new_items(bot_client):
    await _put(bot_client, "camera-moves", {"id": "m1", "name": "Orbit", "prompt": "orbit"})
    await _put(bot_client, "camera-moves", {"id": "m2", "name": "Push", "prompt": "push in"})
    assert [m["id"] for m in await _list(bot_client, "camera-moves")] == ["m1", "m2"]


async def test_delete_and_users_are_kept_apart(bot_client):
    await _put(bot_client, "palettes", {"id": "my:1", "name": "Dusk", "colors": ["#112233"]})
    await _put(bot_client, "palettes", {"id": "my:1", "name": "Hers", "colors": []}, headers=ALICE)
    assert (await bot_client.delete("/comfyreel/palettes/my:1", headers=ALICE)).status == 200
    assert await _list(bot_client, "palettes", ALICE) == []
    assert [p["name"] for p in await _list(bot_client, "palettes")] == ["Dusk"]
    assert (await bot_client.delete("/comfyreel/palettes/nope")).status == 200


@pytest.mark.parametrize("kind", sorted(item_store.COLLECTIONS))
async def test_every_collection_round_trips(bot_client, kind):
    await _put(bot_client, kind, {"id": "x1", "name": "One"})
    assert await _list(bot_client, kind) == [{"id": "x1", "name": "One"}]


async def test_media_assets_keep_their_folder_in_a_column(bot_client):
    asset = {"id": "m1", "name": "Fox", "type": "other", "tags": ["character"], "items": [{"type": "image", "data": {"name": "Fox"}, "addedAt": 5}], "created": 5}
    await _put(bot_client, "media-assets", {**asset, "folder": "f1"}, {"id": "m2", "name": "Loose", "items": []})
    assert await _list(bot_client, "media-assets") == [{**asset, "folder": "f1"}, {"id": "m2", "name": "Loose", "items": []}]
    assert item_store.list_items("default", "media-assets")[0]["folder"] == "f1"


async def test_bad_bodies_and_kinds_are_rejected(bot_client):
    assert (await bot_client.post("/comfyreel/subjects", json={"items": {"id": "x"}})).status == 400
    assert (await _put(bot_client, "subjects", {"name": "no id"})).status == 400
    assert (await _put(bot_client, "subjects", {"id": "a"}, {"id": "a"})).status == 400
    assert (await bot_client.get("/comfyreel/nothing-here")).status == 404
    assert item_store.list_items("default", "subjects") == []
