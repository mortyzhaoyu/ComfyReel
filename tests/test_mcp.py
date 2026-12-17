from __future__ import annotations

import asyncio

import server
from conftest import SENT, write_settings

from ComfyReel.api import chat_store, mcp_commands
from ComfyReel.bot import bot_asks
from ComfyReel.api.bot_turns import ACTIVE_TURNS, _TurnState
from ComfyReel.api.mcp_tools import canvas
from ComfyReel.bot.guide import CORE_MCP_TOOLS
from ComfyReel.bot.providers import TurnHandle


def _rpc(method, params=None, rid=1):
    return {"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}


async def _open_page(client, sid="page-1", project=""):
    server.PromptServer.instance.sockets[sid] = object()
    await client.post("/comfyreel/mcp_client", json={"client_id": sid, "project": project})


async def _answer_commands(client, reply):
    for _ in range(200):
        commands = [d for e, d in SENT if e == "comfyreel-mcp-command"]
        if commands:
            SENT.clear()
            for c in commands:
                await client.post("/comfyreel/mcp_command_result", json={"command_id": c["id"], **reply(c)})
            return commands
        await asyncio.sleep(0.01)
    raise AssertionError("no command was sent")


async def test_mcp_is_off_by_default(bot_client):
    write_settings(**{"enable-mcp": False})
    resp = await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))
    assert resp.status == 403


async def test_tools_list_matches_the_core_list(bot_client):
    tools = (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]
    names = {t["name"] for t in tools}
    assert names == set(CORE_MCP_TOOLS) - {"ask_user"}
    chat = chat_store.create_chat(user="default", project="p", provider="codex")
    with_chat = await (await bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}", json=_rpc("tools/list"))).json()
    assert "ask_user" in {t["name"] for t in with_chat["result"]["tools"]}


async def test_canvas_tool_is_relayed_to_the_project_page(bot_client):
    chat = chat_store.create_chat(user="default", project="proj-7", provider="codex")
    await _open_page(bot_client, project="proj-7")
    call = asyncio.create_task(bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}",
                                               json=_rpc("tools/call", {"name": "get_canvas", "arguments": {}})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"shapes": [], "page": "page:1"}})
    data = await (await call).json()
    assert commands[0]["action"] == "get_canvas" and commands[0]["project"] == "proj-7"
    assert data["result"]["isError"] is False
    assert '"page": "page:1"' in data["result"]["content"][0]["text"]


async def test_view_nodes_pngs_become_image_blocks(bot_client):
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "view_nodes", "arguments": {"ids": ["i-a", "v-b"]}})))
    await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"nodes": [{"id": "i-a"}, {"id": "v-b"}], "pngs": ["QUJD", "REVG"]}})
    content = (await (await call).json())["result"]["content"]
    assert content[1:] == [{"type": "image", "data": "QUJD", "mimeType": "image/png"}, {"type": "image", "data": "REVG", "mimeType": "image/png"}]
    assert "pngs" not in content[0]["text"]


async def test_list_models_keeps_its_image_field(bot_client):
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "list_models", "arguments": {}})))
    await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"image": [{"id": "m"}], "video": []}})
    content = (await (await call).json())["result"]["content"]
    assert len(content) == 1 and '"image": [{"id": "m"}]' in content[0]["text"]


async def test_page_errors_come_back_as_tool_errors(bot_client):
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "focus", "arguments": {"ids": ["x"]}})))
    await _answer_commands(bot_client, lambda c: {"ok": False, "error": "no shape x"})
    result = (await (await call).json())["result"]
    assert result["isError"] is True and "no shape x" in result["content"][0]["text"]


async def test_no_page_times_out_with_a_clear_error(monkeypatch):
    server.PromptServer.instance.sockets["page-1"] = object()
    mcp_commands.note_client("page-1", "p")
    try:
        await mcp_commands.submit_command("get_canvas", {}, "p", timeout=0.05)
    except ValueError as e:
        assert "must stay open" in str(e)
    else:
        raise AssertionError("expected a timeout")


async def test_screenplay_sections_are_relayed_without_asking(bot_client):
    chat = chat_store.create_chat(user="default", project="p", provider="codex", run_mode="ask")
    msg = chat_store.create_message(chat_id=chat["id"], role="assistant", blocks=[], status="streaming")
    ACTIVE_TURNS[chat["id"]] = _TurnState(TurnHandle(), chat["id"], msg["id"], "")
    await _open_page(bot_client, project="p")
    args = {"id": "s-1", "section": "Episode 2: Night", "text": "## Scene 1: Roof, night\nANNA: Hi."}
    call = asyncio.create_task(bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}",
                                               json=_rpc("tools/call", {"name": "write_screenplay", "arguments": args})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"status": "added"}, "changed": True})
    assert (commands[0]["action"], commands[0]["args"]) == ("write_screenplay", args)
    assert '"added"' in (await (await call).json())["result"]["content"][0]["text"]
    assert not [d for e, d in SENT if e == "comfyreel-bot" and d["event"] == "turn_ask"]
    ACTIVE_TURNS.clear()


async def test_read_screenplay_takes_an_optional_section(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    assert tools["read_screenplay"]["inputSchema"]["required"] == ["id"]
    assert tools["write_screenplay"]["inputSchema"]["required"] == ["id", "section", "text"]
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "read_screenplay", "arguments": {"id": "s-1", "section": "Outline"}})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"text": "x" * 5000}})
    assert commands[0]["args"] == {"id": "s-1", "section": "Outline"}
    assert "x" * 5000 in (await (await call).json())["result"]["content"][0]["text"]


async def test_read_script_takes_optional_shots_and_get_canvas_optional_ids(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    assert tools["read_script"]["inputSchema"]["required"] == ["id"]
    assert tools["read_script"]["inputSchema"]["properties"]["shots"]["type"] == "array"
    assert tools["get_canvas"]["inputSchema"]["required"] == []
    assert tools["get_canvas"]["inputSchema"]["properties"]["ids"]["type"] == "array"
    assert "read_script" in tools["get_canvas"]["description"] and "read_script" in tools["read_screenplay"]["description"]
    assert "read_script" in canvas.RESENDABLE
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "read_script", "arguments": {"id": "s-1", "shots": ["2"]}})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"shots": [{"number": 2}]}})
    assert (commands[0]["action"], commands[0]["args"]) == ("read_script", {"id": "s-1", "shots": ["2"]})
    assert '"number": 2' in (await (await call).json())["result"]["content"][0]["text"]


async def test_write_screenplay_places_a_new_section_after_another(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    schema = tools["write_screenplay"]["inputSchema"]
    assert schema["properties"]["after"]["type"] == "string"
    assert "after" not in schema["required"]
    assert "never rewrite" in tools["write_screenplay"]["description"]
    await _open_page(bot_client)
    args = {"id": "s-1", "section": "Props", "text": "## Lamp", "after": "Locations"}
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "write_screenplay", "arguments": args})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"status": "added"}, "changed": True})
    assert commands[0]["args"] == args
    await call


async def test_create_script_passes_its_aspect_ratio(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    assert "9:16" in tools["create_script"]["inputSchema"]["properties"]["aspect_ratio"]["enum"]
    await _open_page(bot_client)
    args = {"shots": [{"plot": "a cat"}], "aspect_ratio": "9:16"}
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "create_script", "arguments": args})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"id": "s-1", "shots": 1}})
    await call
    assert commands[0]["args"] == args


async def test_director_apply_is_relayed_with_a_long_timeout(bot_client, monkeypatch):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    schema = tools["director_apply"]["inputSchema"]
    assert schema["required"] == ["commands"] and set(schema["properties"]) == {"commands", "base_revision", "target_node"}
    timeouts = []
    relay = mcp_commands.submit_command

    async def spy(action, args, project, timeout, client="", chat=""):
        timeouts.append(timeout)
        return await relay(action, args, project, timeout, client, chat)

    monkeypatch.setattr("ComfyReel.api.mcp_tools.canvas.submit_command", spy)
    await _open_page(bot_client)
    args = {"commands": [{"op": "add_character", "ref": "A", "at": {"x": 0, "z": 0.5}}, {"op": "record"}]}
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "director_apply", "arguments": args})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"target_node": "d-1", "revision": "r_1"}, "changed": True})
    assert (commands[0]["action"], commands[0]["args"]) == ("director_apply", args)
    assert timeouts == [180.0]
    assert '"target_node": "d-1"' in (await (await call).json())["result"]["content"][0]["text"]


async def test_director_code_is_relayed_to_the_page(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    schema = tools["director_code"]["inputSchema"]
    assert schema["required"] == ["target_node"] and set(schema["properties"]) == {"target_node", "code"}
    await _open_page(bot_client)
    args = {"target_node": "d-1", "code": "director.group.add(new THREE.AxesHelper(2))"}
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "director_code", "arguments": args})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"target_node": "d-1", "status": "storedUntrusted"}, "changed": True})
    assert (commands[0]["action"], commands[0]["args"]) == ("director_code", args)
    assert '"status": "storedUntrusted"' in (await (await call).json())["result"]["content"][0]["text"]


async def test_generation_asks_first_when_the_chat_runs_in_ask_mode(bot_client):
    chat = chat_store.create_chat(user="default", project="p", provider="codex", run_mode="ask")
    msg = chat_store.create_message(chat_id=chat["id"], role="assistant", blocks=[], status="streaming")
    ACTIVE_TURNS[chat["id"]] = _TurnState(TurnHandle(), chat["id"], msg["id"], "")
    call = asyncio.create_task(bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}", json=_rpc(
        "tools/call", {"name": "apply_tool", "arguments": {"id": "i-a", "tool": "upscale", "prompt": "a cat"}})))
    for _ in range(200):
        asks = [d for e, d in SENT if e == "comfyreel-bot" and d["event"] == "turn_ask"]
        if asks:
            break
        await asyncio.sleep(0.01)
    assert asks[0]["kind"] == "run_approval" and "a cat" in asks[0]["prompt"]
    await bot_client.post(f"/comfyreel/bot/chats/{chat['id']}/asks/{asks[0]['ask_id']}/answer", json={"selected": ["cancel"]})
    result = (await (await call).json())["result"]
    assert '"declined"' in result["content"][0]["text"]
    assert not [d for e, d in SENT if e == "comfyreel-mcp-command"]
    ACTIVE_TURNS.clear()


async def test_picked_shots_still_ask_for_run_approval(bot_client):
    chat = chat_store.create_chat(user="default", project="p", provider="codex", run_mode="ask")
    msg = chat_store.create_message(chat_id=chat["id"], role="assistant", blocks=[], status="streaming")
    ACTIVE_TURNS[chat["id"]] = _TurnState(TurnHandle(), chat["id"], msg["id"], "")
    await _open_page(bot_client, project="p")
    args = {"id": "s-1", "action": "generate_videos", "shots": ["2", "sab12"]}
    call = asyncio.create_task(bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}",
                                               json=_rpc("tools/call", {"name": "script_action", "arguments": args})))
    for _ in range(200):
        asks = [d for e, d in SENT if e == "comfyreel-bot" and d["event"] == "turn_ask"]
        if asks:
            break
        await asyncio.sleep(0.01)
    assert (asks[0]["action"], asks[0]["detail"]) == ("batch", "generate_videos")
    assert not [d for e, d in SENT if e == "comfyreel-mcp-command"]
    await bot_client.post(f"/comfyreel/bot/chats/{chat['id']}/asks/{asks[0]['ask_id']}/answer", json={"selected": ["run"]})
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"created": ["v-1"]}})
    await call
    assert commands[0]["args"] == args
    ACTIVE_TURNS.clear()


async def test_an_unanswered_generation_review_expires_and_cannot_be_answered_later(bot_client, monkeypatch):
    monkeypatch.setattr(bot_asks, "ASK_TIMEOUT_S", 0.05)
    chat = chat_store.create_chat(user="default", project="p", provider="codex", run_mode="ask")
    msg = chat_store.create_message(chat_id=chat["id"], role="assistant", blocks=[], status="streaming")
    ACTIVE_TURNS[chat["id"]] = _TurnState(TurnHandle(), chat["id"], msg["id"], "")
    result = (await (await bot_client.post(f"/comfyreel/mcp?bot_chat={chat['id']}", json=_rpc(
        "tools/call", {"name": "run_nodes", "arguments": {"ids": ["i-a"]}}))).json())["result"]
    assert '"expired"' in result["content"][0]["text"]
    ask = next(d for e, d in SENT if e == "comfyreel-bot" and d["event"] == "turn_ask")
    assert ask["kind"] == "gen_review" and [o["id"] for o in ask["options"]] == ["i-a", "always"]
    resolved = next(d for e, d in SENT if e == "comfyreel-bot" and d["event"] == "turn_ask_resolved")
    assert resolved["status"] == "expired"
    assert chat_store.list_messages(chat["id"])[0]["blocks"][0]["status"] == "expired"
    late = await bot_client.post(f"/comfyreel/bot/chats/{chat['id']}/asks/{ask['ask_id']}/answer", json={"selected": ["run"]})
    assert late.status == 409
    assert not [d for e, d in SENT if e == "comfyreel-mcp-command"]
    ACTIVE_TURNS.clear()


def _route(monkeypatch):
    sent = []
    monkeypatch.setattr(server.PromptServer.instance, "send_sync", lambda event, data, sid=None: sent.append((event, data, sid)))
    return sent


async def _relay_once(client, sent, url, changed=False):
    call = asyncio.create_task(client.post(url, json=_rpc("tools/call", {"name": "add_node", "arguments": {"kind": "text"}})))
    for _ in range(200):
        commands = [(d, sid) for e, d, sid in sent if e == "comfyreel-mcp-command"]
        if commands:
            break
        await asyncio.sleep(0.01)
    await client.post("/comfyreel/mcp_command_result", json={"command_id": commands[0][0]["id"], "ok": True, "result": {"id": "t-1"}, "changed": changed})
    await call
    return [sid for _, sid in commands]


async def test_a_command_goes_to_the_tab_that_sent_the_turn(bot_client, monkeypatch):
    sent = _route(monkeypatch)
    await _open_page(bot_client, "tab-a", "p")
    await _open_page(bot_client, "tab-b", "p")
    chat = chat_store.create_chat(user="default", project="p", provider="codex")
    msg = chat_store.create_message(chat_id=chat["id"], role="assistant", blocks=[], status="streaming")
    ACTIVE_TURNS[chat["id"]] = _TurnState(TurnHandle(), chat["id"], msg["id"], "tab-a")
    assert await _relay_once(bot_client, sent, f"/comfyreel/mcp?bot_chat={chat['id']}") == ["tab-a"]
    server.PromptServer.instance.sockets.pop("tab-a")
    sent.clear()
    assert await _relay_once(bot_client, sent, f"/comfyreel/mcp?bot_chat={chat['id']}") == ["tab-b"]
    ACTIVE_TURNS.clear()


async def test_without_a_turn_the_latest_active_tab_of_the_project_runs_it(bot_client, monkeypatch):
    sent = _route(monkeypatch)
    await _open_page(bot_client, "tab-a", "p")
    await _open_page(bot_client, "tab-b", "p")
    await _open_page(bot_client, "tab-other", "q")
    assert await _relay_once(bot_client, sent, "/comfyreel/mcp?project=p") == ["tab-b"]
    await bot_client.post("/comfyreel/mcp_client", json={"client_id": "tab-a", "project": "p"})
    sent.clear()
    assert await _relay_once(bot_client, sent, "/comfyreel/mcp?project=p") == ["tab-a"]


async def test_a_changed_canvas_tells_the_other_tabs_to_reload(bot_client, monkeypatch):
    sent = _route(monkeypatch)
    await _open_page(bot_client, "tab-a", "p")
    await _relay_once(bot_client, sent, "/comfyreel/mcp?project=p", changed=True)
    assert ("comfyreel-canvas-changed", {"project": "p", "client_id": "tab-a"}, None) in sent


async def test_no_open_page_fails_at_once(bot_client):
    await _open_page(bot_client, "tab-other", "q")
    try:
        await mcp_commands.submit_command("get_canvas", {}, "p", timeout=5)
    except ValueError as e:
        assert "open it in a browser tab" in str(e)
    else:
        raise AssertionError("expected an error")


async def test_read_text_takes_an_optional_offset(bot_client):
    tools = {t["name"]: t for t in (await (await bot_client.post("/comfyreel/mcp", json=_rpc("tools/list"))).json())["result"]["tools"]}
    assert tools["read_text"]["inputSchema"]["required"] == ["id"]
    await _open_page(bot_client)
    call = asyncio.create_task(bot_client.post("/comfyreel/mcp", json=_rpc("tools/call", {"name": "read_text", "arguments": {"id": "t-1", "offset": 6000}})))
    commands = await _answer_commands(bot_client, lambda c: {"ok": True, "result": {"text": "x" * 6000, "next_offset": 12000}})
    assert (commands[0]["action"], commands[0]["args"]) == ("read_text", {"id": "t-1", "offset": 6000})
    assert "x" * 6000 in (await (await call).json())["result"]["content"][0]["text"]
