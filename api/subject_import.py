import json
import os
import sqlite3
import uuid
from typing import Optional

from sqlalchemy import func, select

from . import db
from .project_store import now_ms

DONE = "subjects-to-assets"
TAGS = "media-asset-tags"
KINDS = ("character", "scene", "prop", "effect", "other", "none")
TYPES = {"scene": "scene", "prop": "prop"}
MAX_DEPTH = 3


def _backup(s) -> None:
    path = db.app_path("data.db") + ".before-assets"
    if os.path.exists(path):
        return
    with sqlite3.connect(path) as copy:
        s.connection().connection.driver_connection.backup(copy)
    copy.close()


def _set_pref(s, user: str, key: str, value, now: int) -> None:
    row = s.get(db.Pref, (user, key)) or db.Pref(user=user, key=key)
    row.data = json.dumps(value, ensure_ascii=False)
    row.updated = now
    s.add(row)


class _Folders:
    def __init__(self, s, user: str, now: int):
        self.s, self.user, self.now = s, user, now
        self.pos = s.scalar(select(func.max(db.Folder.pos)).where(db.Folder.user == user)) or 0
        self.made: dict[str, str] = {}

    def get(self, key: str, name: str, parent: Optional[str], reuse: bool) -> str:
        if key in self.made:
            return self.made[key]
        same = select(db.Folder.id).where(db.Folder.user == self.user, db.Folder.scope == "assets", db.Folder.parent.is_(None), db.Folder.name == name)
        found = self.s.scalar(same.order_by(db.Folder.pos)) if reuse else None
        if not found:
            self.pos += 1
            found = uuid.uuid4().hex[:12]
            self.s.add(db.Folder(user=self.user, id=found, scope="assets", parent=parent, name=name, pos=self.pos, created=self.now, updated=self.now))
        self.made[key] = found
        return found


def _items(subject: dict, now: int) -> list[dict]:
    name, video = subject.get("name", ""), subject.get("video")
    main = {"name": name, "prompt": subject.get("description", ""), "outputs": [video or subject.get("image", "")]}
    angles = [{"type": "image", "data": {"name": f"{name} {i}", "outputs": [url]}, "addedAt": now} for i, url in enumerate(subject.get("angles") or [], 2)]
    return [{"type": "video" if video else "image", "data": main, "addedAt": now}, *angles]


def import_subjects(user: str, folders: dict[str, str], tags: dict[str, str]) -> int:
    now = now_ms()
    with db.session() as s:
        done = s.get(db.Pref, (user, DONE))
        if done and json.loads(done.data):
            return 0
        rows = [r for r in s.scalars(select(db.Subject).where(db.Subject.user == user).order_by(db.Subject.pos)) if r.kind != "character"]
        if rows:
            _backup(s)
        chains = {f.id: f for f in s.scalars(select(db.Folder).where(db.Folder.user == user, db.Folder.scope == "subjects"))}
        made = _Folders(s, user, now)
        top = s.scalar(select(func.max(db.Asset.pos)).where(db.Asset.user == user)) or 0
        named: list[str] = []
        for n, row in enumerate(rows, 1):
            subject = json.loads(row.data)
            kind = row.kind if row.kind in KINDS else "other"
            chain, f = [], chains.get(row.folder)
            while f is not None:
                chain.insert(0, f)
                f = chains.get(f.parent)
            root = chain[0].root if chain else kind
            steps = ([(f"kind:{root}", folders[root], True)] if root in folders else []) + [(f.id, f.name, False) for f in chain]
            parent = None
            for key, name, reuse in steps[:MAX_DEPTH]:
                parent = made.get(key, name, parent, reuse)
            own = list(dict.fromkeys(next((k for k, label in tags.items() if t in (k, label)), t) for t in subject.get("tags") or []))
            named += [t for t in own if t not in tags and t not in named]
            cover = subject.get("image") or subject.get("video")
            asset = {"id": row.id, "name": subject.get("name", ""), "type": TYPES.get(kind, "other"), **({"cover": cover} if cover else {}),
                     **({"tags": own} if own else {}), "items": _items(subject, now), "created": subject.get("created", 0)}
            s.add(db.Asset(user=user, id=row.id, pos=top + n, data=json.dumps(asset, ensure_ascii=False), created=row.created, updated=now, folder=parent))
            s.delete(row)
        pref = s.get(db.Pref, (user, TAGS))
        have = json.loads(pref.data) if pref else []
        if [t for t in named if t not in have]:
            _set_pref(s, user, TAGS, have + [t for t in named if t not in have], now)
        _set_pref(s, user, DONE, True, now)
        s.commit()
        return len(rows)
