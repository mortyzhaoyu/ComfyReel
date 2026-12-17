from aiohttp import web

from ..bot.mcp_server import McpServer, rpc_error
from . import chat_store
from ._common import routes
from .bot_turns import ACTIVE_TURNS
from .mcp_tools import TOOLS
from .mcp_tools._context import BOT_CHAT_ID, CLIENT, PROJECT
from .settings import get_setting, mcp_enabled

INSTRUCTIONS = (
    "Window into ComfyReel, a node canvas for AI video creation running on this "
    "ComfyUI. Call get_canvas first. Every canvas tool is executed by the open "
    "ComfyReel page of the project; without that browser tab they fail with a "
    "timeout. run_nodes and apply_tool return at once: wait_nodes on the ids, "
    "then view_nodes to check the result. In replies to the user call nodes by "
    "their name; node ids are for tool calls only. Describe what you did in the "
    "user's words (\"looked at the pictures\", \"changed shot 3\"), never by tool name "
    "such as view_nodes or script_action."
)


# Tools that show a card in the panel chat; an external MCP client has no chat to show it in.
CHAT_TOOLS = ("plan", "suggest_prompts", "handoff", "episode_check")
# What an external client can only run while "External MCP clients can generate" is on.
GENERATING_TOOLS = ("run_nodes", "apply_tool", "script_action", "assemble_cut")
EXTERNAL_RUNS_OFF = ("Generating from an external MCP client is turned off in ComfyReel. Ask the user to turn on "
                     "\"External MCP clients can generate\" in ComfyReel's Agent settings, then call this tool again.")


def _tool_visible(name: str) -> bool:
    return name != "ask_user" or bool(BOT_CHAT_ID.get())


def _chatless_guard(name: str, _arguments: dict) -> str | None:
    if name in GENERATING_TOOLS and not get_setting("bot-external-runs"):
        return EXTERNAL_RUNS_OFF
    return None


SERVER = McpServer(name="comfyreel-mcp", title="ComfyReel", version="1.10.0", instructions=INSTRUCTIONS,
                   tools={name: {**spec, "needs_chat": True} if name in CHAT_TOOLS else spec for name, spec in TOOLS.items()},
                   tool_visible=_tool_visible, has_chat=lambda: bool(BOT_CHAT_ID.get()), chatless_guard=_chatless_guard)


@routes.post("/comfyreel/mcp")
async def mcp_post(request: web.Request) -> web.Response:
    if not mcp_enabled():
        return web.json_response(rpc_error(None, -32000, "ComfyReel MCP is off: turn it on in Agent settings"), status=403)
    chat_id = str(request.query.get("bot_chat") or "")
    chat = chat_store.get_chat(chat_id) if chat_id else None
    turn = ACTIVE_TURNS.get(chat_id) if chat else None
    chat_token = BOT_CHAT_ID.set(chat_id if chat else "")
    project_token = PROJECT.set(chat["project"] if chat else str(request.query.get("project") or ""))
    client_token = CLIENT.set(turn.client_id if turn else "")
    try:
        return await SERVER.respond(request)
    finally:
        BOT_CHAT_ID.reset(chat_token)
        PROJECT.reset(project_token)
        CLIENT.reset(client_token)


@routes.get("/comfyreel/mcp")
async def mcp_get(_request: web.Request) -> web.Response:
    return web.json_response({"error": "SSE streams are not supported; POST JSON-RPC messages instead"}, status=405)


@routes.delete("/comfyreel/mcp")
async def mcp_delete(_request: web.Request) -> web.Response:
    return web.Response(status=200)
