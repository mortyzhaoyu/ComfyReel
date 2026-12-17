from aiohttp import web

from . import upload_store
from ._common import bad_request, json_body, request_user, routes


def _entries(user: str) -> web.Response:
    return web.json_response({"entries": upload_store.list_uploads(user)})


def _ref(raw) -> dict:
    if not isinstance(raw, dict) or not isinstance(raw.get("src"), str) or not raw["src"] or not isinstance(raw.get("project", ""), str):
        raise bad_request("each upload needs a src and a project")
    return {"src": raw["src"], "project": raw.get("project", "")}


def _item(raw) -> dict:
    ok = isinstance(raw, dict) and raw.get("kind") in upload_store.KINDS and isinstance(raw.get("name", ""), str)
    if not ok or not isinstance(raw.get("created"), (int, float)):
        raise bad_request("each upload needs a src, a media kind and a created time")
    return {**_ref(raw), "kind": raw["kind"], "name": raw.get("name", ""), "created": int(raw["created"])}


async def _list(request: web.Request, key: str) -> list:
    items = (await json_body(request)).get(key)
    if not isinstance(items, list):
        raise bad_request(f"{key} must be a list")
    return items


@routes.get("/comfyreel/uploads")
async def list_uploads(request: web.Request) -> web.Response:
    return _entries(request_user(request))


@routes.post("/comfyreel/uploads")
async def add_uploads(request: web.Request) -> web.Response:
    user = request_user(request)
    items = {(i["src"], i["project"]): i for i in map(_item, await _list(request, "items"))}
    upload_store.add_uploads(user, list(items.values()))
    return _entries(user)


@routes.delete("/comfyreel/uploads")
async def remove_uploads(request: web.Request) -> web.Response:
    user = request_user(request)
    upload_store.remove_uploads(user, [_ref(i) for i in await _list(request, "items")])
    return _entries(user)
