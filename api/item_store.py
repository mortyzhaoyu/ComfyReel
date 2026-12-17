import json

from sqlalchemy import delete, func, select

from . import db
from .project_store import now_ms

# kind -> (table, newest first)
COLLECTIONS = {
    "subjects": (db.Subject, True),
    "palettes": (db.Palette, True),
    "camera-moves": (db.CameraMove, False),
    "materials": (db.Material, True),
    "prompt-presets": (db.PromptPreset, True),
    "opening-presets": (db.OpeningPreset, False),
    "templates": (db.Template, True),
    "media-assets": (db.Asset, True),
}

# fields of an item that live in columns of their own
COLUMNS = {"subjects": ("kind", "folder"), "media-assets": ("folder",)}


def _read(row, columns: tuple[str, ...]) -> dict:
    item = json.loads(row.data)
    for c in columns:
        value = getattr(row, c)
        if value is None:
            item.pop(c, None)
        else:
            item[c] = value
    return item


def list_items(user: str, kind: str) -> list[dict]:
    table, newest = COLLECTIONS[kind]
    with db.session() as s:
        rows = s.scalars(select(table).where(table.user == user).order_by(table.pos.desc() if newest else table.pos))
        return [_read(r, COLUMNS.get(kind, ())) for r in rows]


def put_items(user: str, kind: str, items: list[dict]) -> None:
    """Saves each item by its id; new ones join the list in the given order, at the top for newest-first lists."""
    table, newest = COLLECTIONS[kind]
    columns = COLUMNS.get(kind, ())
    now = now_ms()
    with db.session() as s:
        rows = {r.id: r for r in s.scalars(select(table).where(table.user == user, table.id.in_([i["id"] for i in items])))}
        fresh = [i for i in items if i["id"] not in rows]
        top = s.scalar(select(func.max(table.pos)).where(table.user == user)) or 0
        for n, item in enumerate(reversed(fresh) if newest else fresh, 1):
            rows[item["id"]] = table(user=user, id=item["id"], pos=top + n, created=now)
            s.add(rows[item["id"]])
        for item in items:
            row = rows[item["id"]]
            row.data = json.dumps({k: v for k, v in item.items() if k not in columns}, ensure_ascii=False)
            for c in columns:
                setattr(row, c, item.get(c))
            row.updated = now
        s.commit()


def delete_item(user: str, kind: str, item_id: str) -> bool:
    table, _ = COLLECTIONS[kind]
    with db.session() as s:
        gone = s.execute(delete(table).where(table.user == user, table.id == item_id)).rowcount > 0
        s.commit()
        return gone
