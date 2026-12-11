from aiohttp import web

from . import voice_store
from ._common import bad_request, json_body, request_user, routes


def _fields(body: dict) -> dict:
    fields = {}
    for key in ("name", "audio"):
        value = body.get(key)
        if not isinstance(value, str) or not value.strip():
            raise bad_request(f"{key} must be a non-empty string")
        fields[key] = value.strip() if key == "name" else value
    for key in voice_store.META:
        if key in body:
            if not isinstance(body[key], (str, type(None))):
                raise bad_request(f"{key} must be a string")
            fields[key] = body[key] or None
    if "designed" in body:
        if not isinstance(body["designed"], bool):
            raise bad_request("designed must be a boolean")
        fields["designed"] = body["designed"]
    return fields


@routes.get("/comfyreel/voices")
async def list_voices(request: web.Request) -> web.Response:
    return web.json_response({"voices": voice_store.list_voices(request_user(request))})


@routes.post("/comfyreel/voices")
async def add_voice(request: web.Request) -> web.Response:
    user = request_user(request)
    return web.json_response(voice_store.add_voice(user, _fields(await json_body(request))))


@routes.patch("/comfyreel/voices/{vid}")
async def rename_voice(request: web.Request) -> web.Response:
    name = (await json_body(request)).get("name")
    if not isinstance(name, str) or not name.strip():
        raise bad_request("name must be a non-empty string")
    entry = voice_store.rename_voice(request_user(request), request.match_info["vid"], name.strip())
    if entry is None:
        raise web.HTTPNotFound()
    return web.json_response(entry)


@routes.delete("/comfyreel/voices/{vid}")
async def delete_voice(request: web.Request) -> web.Response:
    voice_store.delete_voice(request_user(request), request.match_info["vid"])
    return web.json_response({"ok": True})


def _kokoro_reads(lang: str) -> bool:
    """Whether the installed Kokoro node turns text of this language into the phonemes its voices were trained on (misaki's G2P).
    comfyui-kokoro hands every language to espeak, whose Mandarin and Japanese phonemes the zf_/zm_/jf_/jm_ voices mumble."""
    import ast
    import importlib.util
    import inspect
    import sys

    node = sys.modules.get("nodes")
    cls = getattr(node, "NODE_CLASS_MAPPINGS", {}).get("KokoroGenerator") if node else None
    if cls is None:
        return False
    try:
        tree = ast.parse(inspect.getsource(sys.modules[cls.__module__]))
    except (OSError, TypeError, KeyError):
        return False
    imported = [a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names]
    imported += [n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module]
    uses_misaki = any(name.split(".")[0] == "misaki" for name in imported)
    return uses_misaki and importlib.util.find_spec("misaki") is not None and importlib.util.find_spec(f"misaki.{lang}") is not None


@routes.get("/comfyreel/speech-support")
async def speech_support(_request: web.Request) -> web.Response:
    return web.json_response({"kokoro": {lang: _kokoro_reads(lang) for lang in ("zh", "ja")}})
