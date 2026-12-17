from sqlalchemy import and_, delete, or_, select

from . import db
from .db import Upload

MAX = 3000
KINDS = ("image", "video", "audio")


def _entry(row: Upload) -> dict:
    return {"src": row.src, "kind": row.kind, "name": row.name, "project": row.project, "created": row.created}


def _same(user: str, items: list[dict]):
    return and_(Upload.user == user, or_(*[and_(Upload.src == i["src"], Upload.project == i["project"]) for i in items]))


def list_uploads(user: str) -> list[dict]:
    with db.session() as s:
        return [_entry(r) for r in s.scalars(select(Upload).where(Upload.user == user).order_by(Upload.seq.desc()))]


def add_uploads(user: str, items: list[dict]) -> None:
    with db.session() as s:
        if items:
            s.execute(delete(Upload).where(_same(user, items)))
        for i in items:
            s.add(Upload(user=user, src=i["src"], kind=i["kind"], name=i["name"], project=i["project"], created=i["created"]))
        s.flush()
        keep = select(Upload.seq).where(Upload.user == user).order_by(Upload.seq.desc()).limit(MAX)
        s.execute(delete(Upload).where(Upload.user == user, Upload.seq.not_in(keep)))
        s.commit()


def remove_uploads(user: str, items: list[dict]) -> None:
    if not items:
        return
    with db.session() as s:
        s.execute(delete(Upload).where(_same(user, items)))
        s.commit()
