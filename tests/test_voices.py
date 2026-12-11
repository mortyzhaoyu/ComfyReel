from __future__ import annotations

from ComfyReel.api import voice_store

ALICE = {"comfy-user": "alice"}


async def _add(client, headers=None, **body):
    return await client.post("/comfyreel/voices", json=body, headers=headers)


async def test_voices_are_listed_newest_first_with_their_meta(bot_client):
    first = await (await _add(bot_client, name=" Narrator ", audio="comfyreel/voice_00001_.flac [output]")).json()
    second = await (await _add(bot_client, name="Kid", audio="kid.wav [input]", lang="zh", gender="female", desc="bright", designed=True)).json()
    assert first == {"id": first["id"], "name": "Narrator", "audio": "comfyreel/voice_00001_.flac [output]"}
    assert second == {"id": second["id"], "name": "Kid", "audio": "kid.wav [input]", "lang": "zh", "gender": "female", "desc": "bright", "designed": True}
    listed = (await (await bot_client.get("/comfyreel/voices")).json())["voices"]
    assert listed == [second, first]


async def test_voices_belong_to_their_user(bot_client):
    await _add(bot_client, name="Mine", audio="a.wav")
    await _add(bot_client, ALICE, name="Hers", audio="b.wav")
    assert [v["name"] for v in voice_store.list_voices("default")] == ["Mine"]
    hers = (await (await bot_client.get("/comfyreel/voices", headers=ALICE)).json())["voices"]
    assert [v["name"] for v in hers] == ["Hers"]
    await bot_client.delete(f"/comfyreel/voices/{hers[0]['id']}")
    assert len(voice_store.list_voices("alice")) == 1
    await bot_client.delete(f"/comfyreel/voices/{hers[0]['id']}", headers=ALICE)
    assert voice_store.list_voices("alice") == [] and len(voice_store.list_voices("default")) == 1


async def test_delete_removes_only_that_voice(bot_client):
    keep = await (await _add(bot_client, name="Keep", audio="a.wav")).json()
    drop = await (await _add(bot_client, name="Drop", audio="b.wav")).json()
    assert (await bot_client.delete(f"/comfyreel/voices/{drop['id']}")).status == 200
    assert (await bot_client.delete("/comfyreel/voices/nope")).status == 200
    assert voice_store.list_voices("default") == [keep]


async def test_bad_voice_bodies_are_rejected(bot_client):
    assert (await _add(bot_client, name="x")).status == 400
    assert (await _add(bot_client, name=" ", audio="a.wav")).status == 400
    assert (await _add(bot_client, name="x", audio="a.wav", lang=3)).status == 400
    assert (await _add(bot_client, name="x", audio="a.wav", designed="yes")).status == 400
    assert (await bot_client.get("/comfyreel/voices", headers={"comfy-user": "mallory"})).status == 403
    assert voice_store.list_voices("default") == []


def test_kokoro_reads_chinese_and_japanese_only_through_misaki(monkeypatch, tmp_path):
    import importlib.util
    import sys
    import types

    from ComfyReel.api import voices as api

    def install(source: str):
        path = tmp_path / "kokoro_node.py"
        path.write_text(source, encoding="utf-8")
        spec = importlib.util.spec_from_file_location("kokoro_node", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        monkeypatch.setitem(sys.modules, "kokoro_node", module)
        monkeypatch.setitem(sys.modules, "nodes", types.SimpleNamespace(NODE_CLASS_MAPPINGS={"KokoroGenerator": module.KokoroGenerator}))

    install("class KokoroGenerator:\n    pass  # hands every language to espeak\n")
    assert api._kokoro_reads("zh") is False
    found = {"misaki", "misaki.zh"}
    monkeypatch.setattr(importlib.util, "find_spec", lambda name: object() if name in found else None)
    install("# uses misaki for zh and ja\nclass KokoroGenerator:\n    pass\n")
    assert api._kokoro_reads("zh") is False
    install("# from misaki import zh\nclass KokoroGenerator:\n    note = 'misaki'\n")
    assert api._kokoro_reads("zh") is False
    install("class KokoroGenerator:\n    def generate(self):\n        from misaki import zh\n        return zh\n")
    assert api._kokoro_reads("zh") is True
    assert api._kokoro_reads("ja") is False
    install("try:\n    import misaki.zh\nexcept ImportError:\n    pass\nclass KokoroGenerator:\n    pass\n")
    assert api._kokoro_reads("zh") is True


async def test_a_voice_can_be_renamed(bot_client):
    made = await (await bot_client.post("/comfyreel/voices", json={"name": "Kid", "audio": "kid.wav"})).json()
    res = await bot_client.patch(f"/comfyreel/voices/{made['id']}", json={"name": "  Narrator  "})
    assert (await res.json())["name"] == "Narrator"
    listed = (await (await bot_client.get("/comfyreel/voices")).json())["voices"]
    assert any(v["id"] == made["id"] and v["name"] == "Narrator" for v in listed)
    assert (await bot_client.patch("/comfyreel/voices/nope", json={"name": "x"})).status == 404
    assert (await bot_client.patch(f"/comfyreel/voices/{made['id']}", json={"name": " "})).status == 400
