import os
import threading
from typing import Optional

from sqlalchemy import (
    Boolean,
    Engine,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    create_engine,
    event,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from ._common import app_path
from .db_migrations import add_folder_cover, migrate_folders


class Base(DeclarativeBase):
    pass


class Chat(Base):
    __tablename__ = "comfyreel_chats"
    __table_args__ = (Index("ix_comfyreel_chats_user_project", "user", "project"),)

    id:           Mapped[str] = mapped_column(String, primary_key=True)
    user:         Mapped[str] = mapped_column(String)
    project:      Mapped[str] = mapped_column(String)
    title:        Mapped[str] = mapped_column(String, default="", server_default="")
    provider:     Mapped[str] = mapped_column(String)
    resume_token: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    run_mode:     Mapped[str] = mapped_column(String, default="auto", server_default="auto")
    pinned:       Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    archived:     Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at:   Mapped[float] = mapped_column(Float)
    updated_at:   Mapped[float] = mapped_column(Float)


class Message(Base):
    __tablename__ = "comfyreel_messages"
    __table_args__ = (Index("ix_comfyreel_messages_chat", "chat_id", "seq"), {"sqlite_autoincrement": True})

    seq:                Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    id:                 Mapped[str] = mapped_column(String, unique=True)
    chat_id:            Mapped[str] = mapped_column(String, ForeignKey("comfyreel_chats.id", ondelete="CASCADE"))
    parent_id:          Mapped[Optional[str]] = mapped_column(String, nullable=True)
    role:               Mapped[str] = mapped_column(String)
    blocks:             Mapped[str] = mapped_column(Text)
    status:             Mapped[str] = mapped_column(String)
    resume_token_after: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    usage:              Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at:         Mapped[float] = mapped_column(Float)


class Project(Base):
    __tablename__ = "comfyreel_projects"

    user:         Mapped[str] = mapped_column(String, primary_key=True)
    id:           Mapped[str] = mapped_column(String, primary_key=True)
    name:         Mapped[str] = mapped_column(String, default="")
    cover:        Mapped[str] = mapped_column(String, default="")
    custom_cover: Mapped[bool] = mapped_column(Boolean, default=False)
    rev:          Mapped[int] = mapped_column(Integer, default=0)
    data:         Mapped[str] = mapped_column(Text)
    created:      Mapped[int] = mapped_column(Integer)
    updated:      Mapped[int] = mapped_column(Integer)
    trashed:      Mapped[Optional[int]] = mapped_column(Integer, nullable=True)


class ProjectVersion(Base):
    __tablename__ = "comfyreel_project_versions"
    __table_args__ = (
        ForeignKeyConstraint(["user", "project"], ["comfyreel_projects.user", "comfyreel_projects.id"], ondelete="CASCADE"),
        Index("ix_comfyreel_project_versions", "user", "project", "created"),
        {"sqlite_autoincrement": True},
    )

    seq:     Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user:    Mapped[str] = mapped_column(String)
    project: Mapped[str] = mapped_column(String)
    id:      Mapped[str] = mapped_column(String)
    created: Mapped[int] = mapped_column(Integer)
    nodes:   Mapped[int] = mapped_column(Integer, default=0)
    label:   Mapped[str] = mapped_column(String, default="")
    data:    Mapped[str] = mapped_column(Text)


class Voice(Base):
    __tablename__ = "comfyreel_voices"

    user:     Mapped[str] = mapped_column(String, primary_key=True)
    id:       Mapped[str] = mapped_column(String, primary_key=True)
    name:     Mapped[str] = mapped_column(String, default="")
    audio:    Mapped[str] = mapped_column(String)
    lang:     Mapped[Optional[str]] = mapped_column(String, nullable=True)
    gender:   Mapped[Optional[str]] = mapped_column(String, nullable=True)
    desc:     Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    designed: Mapped[bool] = mapped_column(Boolean, default=False)
    created:  Mapped[int] = mapped_column(Integer)
    updated:  Mapped[int] = mapped_column(Integer)


class Pref(Base):
    __tablename__ = "comfyreel_prefs"

    user:    Mapped[str] = mapped_column(String, primary_key=True)
    key:     Mapped[str] = mapped_column(String, primary_key=True)
    data:    Mapped[str] = mapped_column(Text)
    updated: Mapped[int] = mapped_column(Integer)


class _Item:
    user:    Mapped[str] = mapped_column(String, primary_key=True)
    id:      Mapped[str] = mapped_column(String, primary_key=True)
    pos:     Mapped[int] = mapped_column(Integer)
    data:    Mapped[str] = mapped_column(Text)
    created: Mapped[int] = mapped_column(Integer)
    updated: Mapped[int] = mapped_column(Integer)


class Subject(_Item, Base):
    __tablename__ = "comfyreel_subjects"

    kind:   Mapped[Optional[str]] = mapped_column(String, nullable=True)
    folder: Mapped[Optional[str]] = mapped_column(String, nullable=True)


class Asset(_Item, Base):
    __tablename__ = "comfyreel_assets"

    folder: Mapped[Optional[str]] = mapped_column(String, nullable=True)


class Folder(Base):
    """A folder of one library (its scope). It sits under another folder (parent), under one of the library's built-in roots (root), or at the top."""
    __tablename__ = "comfyreel_folders"
    __table_args__ = (
        ForeignKeyConstraint(["user", "parent"], ["comfyreel_folders.user", "comfyreel_folders.id"]),
        Index("ix_comfyreel_folders_user_scope", "user", "scope", "pos"),
    )

    user:    Mapped[str] = mapped_column(String, primary_key=True)
    id:      Mapped[str] = mapped_column(String, primary_key=True)
    scope:   Mapped[str] = mapped_column(String)
    root:    Mapped[Optional[str]] = mapped_column(String, nullable=True)
    parent:  Mapped[Optional[str]] = mapped_column(String, nullable=True)
    name:    Mapped[str] = mapped_column(String, default="")
    cover:   Mapped[Optional[str]] = mapped_column(String, nullable=True)
    pos:     Mapped[int] = mapped_column(Integer)
    created: Mapped[int] = mapped_column(Integer)
    updated: Mapped[int] = mapped_column(Integer)


class Palette(_Item, Base):
    __tablename__ = "comfyreel_palettes"


class CameraMove(_Item, Base):
    __tablename__ = "comfyreel_camera_moves"


class Material(_Item, Base):
    __tablename__ = "comfyreel_materials"


class PromptPreset(_Item, Base):
    __tablename__ = "comfyreel_prompt_presets"


class OpeningPreset(_Item, Base):
    __tablename__ = "comfyreel_opening_presets"


class Template(_Item, Base):
    __tablename__ = "comfyreel_templates"


class HistoryEntry(Base):
    __tablename__ = "comfyreel_history"
    __table_args__ = (Index("ix_comfyreel_history_user_pos", "user", "pos"), {"sqlite_autoincrement": True})

    seq:     Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user:    Mapped[str] = mapped_column(String)
    pos:     Mapped[int] = mapped_column(Integer)
    src:     Mapped[str] = mapped_column(String)
    kind:    Mapped[str] = mapped_column(String)
    name:    Mapped[str] = mapped_column(String, default="")
    prompt:  Mapped[str] = mapped_column(Text, default="")
    project: Mapped[str] = mapped_column(String, default="")
    node:    Mapped[str] = mapped_column(String, default="")
    created: Mapped[int] = mapped_column(Integer)
    rating:  Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    removed: Mapped[bool] = mapped_column(Boolean, default=False)


class Upload(Base):
    __tablename__ = "comfyreel_uploads"
    __table_args__ = (Index("ix_comfyreel_uploads_user_seq", "user", "seq"), {"sqlite_autoincrement": True})

    seq:     Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user:    Mapped[str] = mapped_column(String)
    src:     Mapped[str] = mapped_column(String)
    kind:    Mapped[str] = mapped_column(String)
    name:    Mapped[str] = mapped_column(String, default="")
    project: Mapped[str] = mapped_column(String, default="")
    created: Mapped[int] = mapped_column(Integer)


class CustomWorkflow(Base):
    __tablename__ = "comfyreel_custom_workflows"

    user:    Mapped[str] = mapped_column(String, primary_key=True)
    action:  Mapped[str] = mapped_column(String, primary_key=True)
    file:    Mapped[str] = mapped_column(String, primary_key=True)
    graph:   Mapped[str] = mapped_column(Text)
    created: Mapped[int] = mapped_column(Integer)
    updated: Mapped[int] = mapped_column(Integer)


class CustomAction(Base):
    __tablename__ = "comfyreel_custom_actions"

    user:    Mapped[str] = mapped_column(String, primary_key=True)
    id:      Mapped[str] = mapped_column(String, primary_key=True)
    data:    Mapped[str] = mapped_column(Text)
    created: Mapped[int] = mapped_column(Integer)
    updated: Mapped[int] = mapped_column(Integer)


class Skill(Base):
    __tablename__ = "comfyreel_skills"

    user:    Mapped[str] = mapped_column(String, primary_key=True)
    id:      Mapped[str] = mapped_column(String, primary_key=True)
    folder:  Mapped[bool] = mapped_column(Boolean, default=False)
    files:   Mapped[str] = mapped_column(Text)
    created: Mapped[int] = mapped_column(Integer)
    updated: Mapped[int] = mapped_column(Integer)


_engines: dict[str, Engine] = {}
_lock = threading.Lock()


def _engine() -> Engine:
    path = app_path("data.db")
    with _lock:
        engine = _engines.get(path)
        if engine is None:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            engine = create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})

            @event.listens_for(engine, "connect")
            def _pragmas(dbapi_conn, _):
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA journal_mode=WAL")
                cur.execute("PRAGMA foreign_keys=ON")
                cur.close()

            Base.metadata.create_all(engine)
            migrate_folders(engine, path)
            add_folder_cover(engine)
            _engines[path] = engine
        return engine


def session() -> Session:
    return Session(_engine(), expire_on_commit=False)
