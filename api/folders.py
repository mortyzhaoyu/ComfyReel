from typing import Optional

from aiohttp import web

from . import folder_store
from ._common import bad_request, error, json_body, request_user, routes


def _scope(value) -> str:
    if value not in folder_store.SCOPES:
        raise bad_request("unknown scope")
    return value


def _place(body: dict) -> tuple[Optional[str], Optional[str]]:
    root, parent = body.get("root"), body.get("parent")
    if not all(v is None or (isinstance(v, str) and v) for v in (root, parent)):
        raise bad_request("root and parent must be names or null")
    return root, parent


def _name(body: dict) -> str:
    if not isinstance(body.get("name"), str):
        raise bad_request("name must be text")
    return body["name"]


@routes.get("/comfyreel/folders")
async def list_folders(request: web.Request) -> web.Response:
    return web.json_response({"folders": folder_store.list_folders(request_user(request), _scope(request.query.get("scope")))})


@routes.post("/comfyreel/folders")
async def add_folder(request: web.Request) -> web.Response:
    user = request_user(request)
    body = await json_body(request)
    try:
        return web.json_response(folder_store.add_folder(user, _scope(body.get("scope")), _name(body), *_place(body)))
    except LookupError as e:
        return error(str(e), 404)
    except ValueError as e:
        return error(str(e), 400)


@routes.patch("/comfyreel/folders/{fid}")
async def update_folder(request: web.Request) -> web.Response:
    user = request_user(request)
    fid = request.match_info["fid"]
    body = await json_body(request)
    try:
        if "root" in body or "parent" in body:
            return web.json_response(folder_store.move_folder(user, fid, *_place(body)))
        if "cover" in body:
            if not (body["cover"] is None or isinstance(body["cover"], str)):
                raise bad_request("cover must be text or null")
            return web.json_response(folder_store.set_cover(user, fid, body["cover"] or None))
        return web.json_response(folder_store.rename_folder(user, fid, _name(body)))
    except LookupError as e:
        return error(str(e), 404)
    except ValueError as e:
        return error(str(e), 400)


@routes.delete("/comfyreel/folders/{fid}")
async def delete_folder(request: web.Request) -> web.Response:
    try:
        folder_store.delete_folder(request_user(request), request.match_info["fid"])
    except LookupError:
        pass
    return web.json_response({"ok": True})
