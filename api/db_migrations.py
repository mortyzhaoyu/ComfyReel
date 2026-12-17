import json
import logging
import sqlite3

from sqlalchemy import Engine


def add_folder_cover(engine: Engine) -> None:
    with engine.begin() as conn:
        if "cover" not in {r[1] for r in conn.exec_driver_sql("PRAGMA table_info(comfyreel_folders)")}:
            conn.exec_driver_sql("ALTER TABLE comfyreel_folders ADD COLUMN cover VARCHAR")


def migrate_folders(engine: Engine, path: str) -> None:
    """Moves folders from JSON rows in comfyreel_asset_folders to comfyreel_folders, and a subject's kind and folder to columns.

    Runs once, on a database made before the folder table. The database is copied first and the old table is kept."""
    raw = engine.raw_connection()
    db = raw.driver_connection
    isolation = db.isolation_level
    db.isolation_level = None
    try:
        cur = raw.cursor()
        if "folder" in {r[1] for r in cur.execute("PRAGMA table_info(comfyreel_subjects)")}:
            return
        with sqlite3.connect(path + ".before-folders") as copy:
            db.backup(copy)
        copy.close()
        cur.execute("BEGIN")
        try:
            cur.execute("ALTER TABLE comfyreel_subjects ADD COLUMN kind VARCHAR")
            cur.execute("ALTER TABLE comfyreel_subjects ADD COLUMN folder VARCHAR")
            old = []
            if cur.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='comfyreel_asset_folders'").fetchone():
                old = [(user, pos, created, updated, json.loads(data)) for user, pos, data, created, updated in
                       cur.execute("SELECT user, pos, data, created, updated FROM comfyreel_asset_folders").fetchall()]
            known = {(user, f["id"]) for user, *_, f in old}
            for user, pos, created, updated, f in old:
                parent = f.get("parent")
                root = parent if parent and (user, parent) not in known else None
                cur.execute("INSERT INTO comfyreel_folders (user, id, scope, root, name, pos, created, updated) VALUES (?, ?, 'subjects', ?, ?, ?, ?, ?)",
                            (user, f["id"], root, f.get("name", ""), pos, created, updated))
            for user, *_, f in old:
                if (user, f.get("parent")) in known:
                    cur.execute("UPDATE comfyreel_folders SET parent = ? WHERE user = ? AND id = ?", (f["parent"], user, f["id"]))
            for user, sid, data in cur.execute("SELECT user, id, data FROM comfyreel_subjects").fetchall():
                s = json.loads(data)
                folder = s.get("folder") if (user, s.get("folder")) in known else None
                cur.execute("UPDATE comfyreel_subjects SET kind = ?, folder = ? WHERE user = ? AND id = ?", (s.get("kind"), folder, user, sid))
            cur.execute("COMMIT")
        except Exception:
            cur.execute("ROLLBACK")
            raise
        logging.info("[ComfyReel] migrated: %d folders to comfyreel_folders, copy of the old database at %s.before-folders", len(old), path)
    finally:
        db.isolation_level = isolation
        raw.close()
