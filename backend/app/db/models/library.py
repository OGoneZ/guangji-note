"""Content library schema.

The library is the product's primary data: one content item may have many
sources, assets, jobs, notes and progress records. Processing state lives on
independent columns so an item can be readable while archiving or note
generation is still pending or has failed.
"""

import uuid
from datetime import UTC, datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)

from app.db.engine import Base


def utcnow():
    """Naive UTC, matching how SQLite stores DateTime for this project."""
    return datetime.now(UTC).replace(tzinfo=None)


def new_id():
    return uuid.uuid4().hex


ITEM_KINDS = ("video", "article", "link")

# Archive / transcript / note lifecycles are independent; "ready" is only ever
# set after the corresponding verification step succeeded.
ARCHIVE_STATES = ("none", "queued", "running", "verifying", "ready", "failed", "canceled", "missing")
JOB_STATES = ("none", "queued", "running", "ready", "failed", "canceled")


class LibraryItem(Base):
    __tablename__ = "library_items"

    id = Column(String(32), primary_key=True, default=new_id)
    kind = Column(String(16), nullable=False)
    title = Column(String(500), nullable=False, default="")
    author = Column(String(200), nullable=False, default="")
    canonical_url = Column(Text, nullable=False, default="")
    excerpt = Column(Text, nullable=False, default="")
    # Article snapshots keep their text here so the search index survives
    # ordinary item updates (star / tag / trash) that fire the FTS triggers.
    body_text = Column(Text, nullable=False, default="")
    default_note_version_id = Column(String(32), nullable=True)
    cover_asset_id = Column(String(32), nullable=True)
    duration_seconds = Column(Float, nullable=True)
    reading_seconds = Column(Integer, nullable=True)
    starred = Column(Boolean, nullable=False, default=False)
    later = Column(Boolean, nullable=False, default=False)
    source_status = Column(String(16), nullable=False, default="unknown")
    archive_status = Column(String(16), nullable=False, default="none")
    transcript_status = Column(String(16), nullable=False, default="none")
    note_status = Column(String(16), nullable=False, default="none")
    trashed_at = Column(DateTime, nullable=True)
    revision = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)


class ItemSource(Base):
    __tablename__ = "item_sources"
    __table_args__ = (UniqueConstraint("platform", "source_id", name="uq_item_source_identity"),)

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    platform = Column(String(32), nullable=False)
    source_id = Column(String(128), nullable=True)
    source_url = Column(Text, nullable=False, default="")
    is_primary = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, nullable=False, default=utcnow)


class Collection(Base):
    __tablename__ = "collections"

    id = Column(String(32), primary_key=True, default=new_id)
    name = Column(String(80), nullable=False, unique=True)
    position = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, nullable=False, default=utcnow)


class ItemCollection(Base):
    __tablename__ = "item_collections"

    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), primary_key=True)
    collection_id = Column(String(32), ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True)


class Tag(Base):
    __tablename__ = "tags"

    id = Column(String(32), primary_key=True, default=new_id)
    name = Column(String(60), nullable=False, unique=True)
    created_at = Column(DateTime, nullable=False, default=utcnow)


class ItemTag(Base):
    __tablename__ = "item_tags"

    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), primary_key=True)
    tag_id = Column(String(32), ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True)


class Asset(Base):
    """A stored file. ``rel_path`` is always relative to the archive root."""

    __tablename__ = "assets"

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String(24), nullable=False)
    rel_path = Column(Text, nullable=False)
    bytes = Column(Integer, nullable=False, default=0)
    sha256 = Column(String(64), nullable=True)
    media_info = Column(Text, nullable=False, default="{}")
    status = Column(String(16), nullable=False, default="ready")
    created_at = Column(DateTime, nullable=False, default=utcnow)


class Job(Base):
    __tablename__ = "jobs"

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String(24), nullable=False)
    status = Column(String(16), nullable=False, default="queued")
    stage = Column(String(32), nullable=False, default="")
    attempts = Column(Integer, nullable=False, default=0)
    max_attempts = Column(Integer, nullable=False, default=3)
    error_code = Column(String(48), nullable=False, default="")
    error_message = Column(Text, nullable=False, default="")
    payload = Column(Text, nullable=False, default="{}")
    lease_owner = Column(String(64), nullable=True)
    lease_expires_at = Column(DateTime, nullable=True)
    cancel_requested = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    started_at = Column(DateTime, nullable=True)
    finished_at = Column(DateTime, nullable=True)


class Transcript(Base):
    __tablename__ = "transcripts"

    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), primary_key=True)
    language = Column(String(32), nullable=False, default="")
    source = Column(String(32), nullable=False, default="")
    timestamps_trusted = Column(Boolean, nullable=False, default=False)
    full_text = Column(Text, nullable=False, default="")
    segments = Column(Text, nullable=False, default="[]")
    created_at = Column(DateTime, nullable=False, default=utcnow)


class NoteVersion(Base):
    __tablename__ = "note_versions"

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    content = Column(Text, nullable=False, default="")
    model_name = Column(String(120), nullable=False, default="")
    style = Column(String(120), nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=utcnow)


class ItemProgress(Base):
    __tablename__ = "item_progress"

    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), primary_key=True)
    position_seconds = Column(Float, nullable=True)
    anchor = Column(Text, nullable=False, default="{}")
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)


class PersonalNote(Base):
    __tablename__ = "personal_notes"

    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), primary_key=True)
    content = Column(Text, nullable=False, default="")
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)


class Annotation(Base):
    """A highlight on one article block (paragraph-level, re-render safe)."""

    __tablename__ = "annotations"

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    kind = Column(String(16), nullable=False, default="block")
    block_id = Column(String(32), nullable=False)
    quote = Column(Text, nullable=False, default="")
    note = Column(Text, nullable=False, default="")
    # Position inside the block plus surrounding text, so the highlight still
    # resolves if the article is re-extracted or re-rendered with different CSS.
    char_start = Column(Integer, nullable=False, default=0)
    char_end = Column(Integer, nullable=False, default=0)
    context_before = Column(Text, nullable=False, default="")
    context_after = Column(Text, nullable=False, default="")
    created_at = Column(DateTime, nullable=False, default=utcnow)


class AskTurn(Base):
    """One persisted Q&A turn for an item.

    The conversation is server data: it must survive a reload and be reusable as
    context, so an answer can no longer vanish with the page.
    """

    __tablename__ = "ask_turns"

    id = Column(String(32), primary_key=True, default=new_id)
    item_id = Column(String(32), ForeignKey("library_items.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(16), nullable=False, default="user")
    content = Column(Text, nullable=False, default="")
    # Only an assistant turn carries jump targets; JSON keeps them render-ready.
    citations = Column(Text, nullable=False, default="[]")
    anchors = Column(Text, nullable=False, default="[]")
    created_at = Column(DateTime, nullable=False, default=utcnow)


class LibrarySetting(Base):
    __tablename__ = "library_settings"

    key = Column(String(80), primary_key=True)
    value = Column(Text, nullable=False, default="null")
    updated_at = Column(DateTime, nullable=False, default=utcnow, onupdate=utcnow)
