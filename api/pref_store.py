import json

from . import db
from .db import Pref
from .project_store import now_ms

KEYS = {"voice-favs", "mark-uploads", "fonts", "toolbar", "toolbar-picks", "director-precise", "skill-favorites", "camera-favorites", "material-favorites", "material-recent", "asset-tags", "media-asset-tags", "subjects-to-assets", "subject-views", "lora-favorites", "tool-workflows", "tool-prompts", "default-resolution", "default-video-resolution"}


def get_pref(user: str, key: str):
    with db.session() as s:
        row = s.get(Pref, (user, key))
        return json.loads(row.data) if row else None


def set_pref(user: str, key: str, value) -> None:
    with db.session() as s:
        row = s.get(Pref, (user, key))
        if row is None:
            row = Pref(user=user, key=key)
            s.add(row)
        row.data = json.dumps(value, ensure_ascii=False)
        row.updated = now_ms()
        s.commit()
