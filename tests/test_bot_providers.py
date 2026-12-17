from __future__ import annotations

import pytest

from conftest import wait_bot_done as _wait_done, write_settings
from ComfyReel.bot import get_provider
from ComfyReel.bot._cli_common import TOOL_RESULT_CAP
from ComfyReel.bot.guide import CORE_MCP_TOOLS, HOST
from ComfyReel.bot.providers import BotEvent, TurnHandle, TurnRequest


@pytest.fixture()
def client(bot_client):
    return bot_client


def test_every_provider_is_registered_with_the_comfyreel_host():
    for provider_id in ("claude-code", "codex", "qwen-code", "deepseek-harness", "hermes", "codebuddy", "opencode",
                        "antigravity", "local-llm"):
        provider = get_provider(provider_id)
        assert provider is not None and provider._host is HOST
    assert HOST.name == "comfyreel" and HOST.core_tools == tuple(CORE_MCP_TOOLS)
    assert HOST.context_usage is True


def test_the_agent_runs_without_the_users_own_cli_setup_and_turns_are_timed():
    from ComfyReel.api.bot_turns import RUNNER

    assert HOST.quiet_home is True
    assert RUNNER.timer is not None and RUNNER.stop_grace is True and RUNNER.interim_text is True


async def test_the_web_search_setting_reaches_the_turn(client, fake_provider):
    write_settings(**{"bot-web-search": True})
    chat = (await (await client.post("/comfyreel/bot/chats", json={"provider": "fake-test", "project": "p"})).json())["chat"]
    await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "hi"})
    await _wait_done(client, chat["id"])
    assert fake_provider.last_turn.web_search is True


async def test_status_reports_models(client, fake_provider):
    resp = await client.get("/comfyreel/bot/status")
    data = await resp.json()
    entry = next(p for p in data["providers"] if p["id"] == "fake-test")
    assert entry["models"] == []


async def test_setting_reaches_provider(client, fake_provider):
    write_settings(**{"bot-model-fake-test": "shiny-model"})
    resp = await client.post("/comfyreel/bot/chats", json={"project": "p", "provider": "fake-test"})
    chat = (await resp.json())["chat"]
    resp = await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "hello"})
    assert resp.status == 200
    await _wait_done(client, chat["id"])
    assert fake_provider.last_turn.model == "shiny-model"


async def test_stateless_provider_gets_history(client, fake_stateless):
    fake_stateless.script = [BotEvent(t="delta", text="first answer")]
    resp = await client.post("/comfyreel/bot/chats", json={"project": "p", "provider": "fake-stateless"})
    chat = (await resp.json())["chat"]
    await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "first question"})
    await _wait_done(client, chat["id"])
    assert fake_stateless.last_turn.history == []
    fake_stateless.script = [BotEvent(t="delta", text="second answer")]
    await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "second question"})
    await _wait_done(client, chat["id"])
    assert fake_stateless.last_turn.history == [
        {"role": "user", "text": "first question"},
        {"role": "assistant", "text": "first answer"},
    ]


async def test_stateful_provider_gets_no_history(client, fake_provider):
    resp = await client.post("/comfyreel/bot/chats", json={"project": "p", "provider": "fake-test"})
    chat = (await resp.json())["chat"]
    await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "one"})
    await _wait_done(client, chat["id"])
    assert fake_provider.last_turn.history is None


async def test_blank_setting_means_default(client, fake_provider):
    resp = await client.post("/comfyreel/bot/chats", json={"project": "p", "provider": "fake-test"})
    chat = (await resp.json())["chat"]
    resp = await client.post(f"/comfyreel/bot/chats/{chat['id']}/send", json={"text": "hello"})
    assert resp.status == 200
    await _wait_done(client, chat["id"])
    assert fake_provider.last_turn.model == ""


async def test_local_llm_gives_the_model_the_whole_tool_result_and_the_chat_a_capped_one(monkeypatch):
    provider = get_provider("local-llm")
    text = "x" * (TOOL_RESULT_CAP + 2500)
    sent: list[list[dict]] = []

    async def request(_session, _method, url, *, headers, json_body=None, timeout=120):
        if json_body.get("method") == "tools/list":
            return {"result": {"tools": [{"name": "read_text", "inputSchema": {"type": "object"}}]}}
        if json_body.get("method") == "tools/call":
            return {"result": {"content": [{"type": "text", "text": text}]}}
        sent.append([dict(m) for m in json_body["messages"]])
        if len(sent) == 1:
            return {"choices": [{"message": {"tool_calls": [{"id": "c1", "function": {"name": "read_text", "arguments": "{\"id\": \"t-1\"}"}}]}}]}
        return {"choices": [{"message": {"content": "done"}}]}

    monkeypatch.setattr(provider, "_request_json", request)
    monkeypatch.setattr(provider, "_base_url_source", lambda: "http://llm/v1")
    events: list[BotEvent] = []

    async def emit(event):
        events.append(event)

    result = await provider.send(TurnRequest(chat_id="c", user_text="read it", mcp_endpoint="http://mcp", model="m"), emit, TurnHandle())
    assert not result.error and not result.aborted
    assert sent[1][-1] == {"role": "tool", "tool_call_id": "c1", "content": text}
    shown = next(e for e in events if e.t == "tool_result").text
    assert shown == text[:TOOL_RESULT_CAP] + "\n…[truncated 2500 chars]"
