from aiohttp import web

from . import item_store, subject_import
from ._common import bad_request, json_body, request_user, routes

KIND = "{kind:" + "|".join(item_store.COLLECTIONS) + "}"


def _items(body: dict) -> list[dict]:
    items = body.get("items")
    if not isinstance(items, list) or not all(isinstance(i, dict) and isinstance(i.get("id"), str) and i["id"] for i in items):
        raise bad_request("items must be a list of objects with an id")
    if len({i["id"] for i in items}) != len(items):
        raise bad_request("items must have distinct ids")
    return items


@routes.get(f"/comfyreel/{KIND}")
async def list_items(request: web.Request) -> web.Response:
    return web.json_response({"items": item_store.list_items(request_user(request), request.match_info["kind"])})


@routes.post(f"/comfyreel/{KIND}")
async def put_items(request: web.Request) -> web.Response:
    user = request_user(request)
    item_store.put_items(user, request.match_info["kind"], _items(await json_body(request)))
    return web.json_response({"ok": True})


@routes.post("/comfyreel/media-assets/import-subjects")
async def import_subjects(request: web.Request) -> web.Response:
    user = request_user(request)
    body = await json_body(request)
    names = [body.get("folders"), body.get("tags")]
    if not all(isinstance(x, dict) and all(isinstance(v, str) for v in x.values()) for x in names):
        raise bad_request("folders and tags must map names to text")
    return web.json_response({"moved": subject_import.import_subjects(user, *names)})


@routes.delete(f"/comfyreel/{KIND}/{{iid}}")
async def delete_item(request: web.Request) -> web.Response:
    item_store.delete_item(request_user(request), request.match_info["kind"], request.match_info["iid"])
    return web.json_response({"ok": True})
