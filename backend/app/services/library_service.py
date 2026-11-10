"""Library reads and writes.

Every function takes an explicit Session so callers control transaction scope
(the router commits once per request; tests wrap a transaction).
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json

import re

from sqlalchemy import case, false, func, select, text
from sqlalchemy.orm import Session

from app.db.models.library import (
    Annotation,
    LibrarySetting,
    NoteVersion,
    Transcript,
    Collection,
    ItemCollection,
    ItemProgress,
    ItemSource,
    ItemTag,
    LibraryItem,
    PersonalNote,
    Tag,
    utcnow,
)
from app.services.ingestion_service import ParsedLink, parse_link

MAX_TAGS_PER_ITEM = 20
MAX_TITLE = 500


class LibraryError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat().replace("+00:00", "Z")


# --------------------------------------------------------------------------
# lookups
# --------------------------------------------------------------------------

def _sources_by_item(db: Session, item_ids: list[str]) -> dict[str, ItemSource]:
    if not item_ids:
        return {}
    rows = db.execute(
        select(ItemSource).where(ItemSource.item_id.in_(item_ids)).order_by(ItemSource.is_primary.desc())
    ).scalars()
    result: dict[str, ItemSource] = {}
    for row in rows:
        result.setdefault(row.item_id, row)
    return result


def _tags_by_item(db: Session, item_ids: list[str]) -> dict[str, list[str]]:
    if not item_ids:
        return {}
    rows = db.execute(
        select(ItemTag.item_id, Tag.name)
        .join(Tag, Tag.id == ItemTag.tag_id)
        .where(ItemTag.item_id.in_(item_ids))
        .order_by(Tag.name)
    ).all()
    result: dict[str, list[str]] = {}
    for item_id, name in rows:
        result.setdefault(item_id, []).append(name)
    return result


def _collections_by_item(db: Session, item_ids: list[str]) -> dict[str, list[dict]]:
    if not item_ids:
        return {}
    rows = db.execute(
        select(ItemCollection.item_id, Collection.id, Collection.name)
        .join(Collection, Collection.id == ItemCollection.collection_id)
        .where(ItemCollection.item_id.in_(item_ids))
        .order_by(Collection.position, Collection.name)
    ).all()
    result: dict[str, list[dict]] = {}
    for item_id, collection_id, name in rows:
        result.setdefault(item_id, []).append({"id": collection_id, "name": name})
    return result


def item_dto(
    item: LibraryItem,
    source: ItemSource | None = None,
    tags: list[str] | None = None,
    collections: list[dict] | None = None,
) -> dict:
    return {
        "id": item.id,
        "kind": item.kind,
        "title": item.title,
        "author": item.author,
        "canonical_url": item.canonical_url,
        "excerpt": item.excerpt,
        "cover_asset_id": item.cover_asset_id,
        "duration_seconds": item.duration_seconds,
        "reading_seconds": item.reading_seconds,
        "starred": bool(item.starred),
        "later": bool(item.later),
        "source_status": item.source_status,
        "archive_status": item.archive_status,
        "transcript_status": item.transcript_status,
        "note_status": item.note_status,
        "trashed": item.trashed_at is not None,
        "trashed_at": iso(item.trashed_at),
        "revision": item.revision,
        "created_at": iso(item.created_at),
        "updated_at": iso(item.updated_at),
        "platform": (source.platform if source else ""),
        "source_id": (source.source_id if source else None),
        "source_url": (source.source_url if source else item.canonical_url),
        "tags": tags or [],
        "collections": collections or [],
    }


def _progress_by_item(db: Session, item_ids: list[str]) -> dict[str, ItemProgress]:
    if not item_ids:
        return {}
    rows = db.execute(
        select(ItemProgress).where(ItemProgress.item_id.in_(item_ids))
    ).scalars()
    return {row.item_id: row for row in rows}


def dto_many(db: Session, items: list[LibraryItem]) -> list[dict]:
    ids = [item.id for item in items]
    sources = _sources_by_item(db, ids)
    tags = _tags_by_item(db, ids)
    collections = _collections_by_item(db, ids)
    progress = _progress_by_item(db, ids)
    result = []
    for item in items:
        data = item_dto(item, sources.get(item.id), tags.get(item.id), collections.get(item.id))
        # Enough for the "continue watching/reading" row without loading detail.
        record = progress.get(item.id)
        data["position_seconds"] = record.position_seconds if record else None
        if record:
            anchor = json.loads(record.anchor or "{}")
            block = str(anchor.get("block") or "")
            data["reading_location"] = anchor.get("section") or anchor.get("label")
            if not data["reading_location"] and re.fullmatch(r"b[0-9]+", block):
                data["reading_location"] = f"第 {int(block[1:])} 段"
            data["reading_percent"] = anchor.get("percent")
        result.append(data)
    return result


def get_item(db: Session, item_id: str) -> LibraryItem:
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise LibraryError("item_not_found", "收藏不存在", 404)
    return item


def get_item_detail(db: Session, item_id: str) -> dict:
    item = get_item(db, item_id)
    data = dto_many(db, [item])[0]
    progress = db.get(ItemProgress, item_id)
    note = db.get(PersonalNote, item_id)
    transcript = db.get(Transcript, item_id)
    # "platform-subtitles" means the captions came from the platform itself;
    # anything else was produced by ASR. The player uses this to decide whether
    # captions may be shown by default (ASR captions duplicate burned-in ones).
    data["transcript_source"] = transcript.source if transcript else ""
    data["progress"] = {
        "position_seconds": progress.position_seconds if progress else None,
        "anchor": json.loads(progress.anchor) if progress else {},
        "updated_at": iso(progress.updated_at) if progress else None,
    }
    data["personal_note"] = {
        "content": note.content if note else "",
        "updated_at": iso(note.updated_at) if note else None,
    }
    return data


# --------------------------------------------------------------------------
# create
# --------------------------------------------------------------------------

def _get_or_create_tags(db: Session, item_id: str, names: list[str]) -> None:
    seen: list[str] = []
    for raw in names:
        name = (raw or "").strip()[:60]
        if name and name not in seen:
            seen.append(name)
    for name in seen[:MAX_TAGS_PER_ITEM]:
        tag = db.execute(select(Tag).where(Tag.name == name)).scalar_one_or_none()
        if tag is None:
            tag = Tag(name=name)
            db.add(tag)
            db.flush()
        exists = db.get(ItemTag, {"item_id": item_id, "tag_id": tag.id})
        if exists is None:
            db.add(ItemTag(item_id=item_id, tag_id=tag.id))


def _set_collections(db: Session, item_id: str, collection_ids: list[str]) -> None:
    db.execute(
        ItemCollection.__table__.delete().where(ItemCollection.item_id == item_id)
    )
    for collection_id in dict.fromkeys(collection_ids):
        if db.get(Collection, collection_id) is None:
            raise LibraryError("collection_not_found", "收藏夹不存在", 404)
        db.add(ItemCollection(item_id=item_id, collection_id=collection_id))


def _find_existing(db: Session, parsed: ParsedLink) -> LibraryItem | None:
    if parsed.source_id:
        row = db.execute(
            select(ItemSource).where(
                ItemSource.platform == parsed.platform,
                ItemSource.source_id == parsed.source_id,
            )
        ).scalar_one_or_none()
        if row is not None:
            return db.get(LibraryItem, row.item_id)
    if parsed.platform == "xiaohongshu":
        item_id = db.execute(select(ItemSource.item_id).where(
            ItemSource.platform == parsed.platform, ItemSource.source_url == parsed.original_url
        ).limit(1)).scalar_one_or_none()
        if item_id:
            return db.get(LibraryItem, item_id)
    if parsed.canonical_url:
        return db.execute(
            select(LibraryItem).where(LibraryItem.canonical_url == parsed.canonical_url)
        ).scalars().first()
    return None


def preview_item(db: Session, url: str) -> dict:
    parsed = parse_link(url)
    existing = _find_existing(db, parsed)
    return {
        "kind": parsed.kind, "platform": parsed.platform, "url": parsed.canonical_url,
        "existing": get_item_detail(db, existing.id) if existing is not None else None,
    }


def create_item(
    db: Session,
    *,
    url: str,
    title: str = "",
    author: str = "",
    collection_ids: list[str] | None = None,
    tags: list[str] | None = None,
) -> tuple[dict, bool]:
    """Returns (item, created). Duplicate links resolve to the existing item."""
    parsed = parse_link(url)

    existing = _find_existing(db, parsed)
    if existing is not None:
        # The same content reached us through another URL: keep the new source
        # so later archiving can pick whichever link still works.
        already = db.execute(
            select(ItemSource).where(
                ItemSource.item_id == existing.id, ItemSource.source_url == parsed.original_url
            )
        ).scalar_one_or_none()
        if already is None:
            db.add(ItemSource(
                item_id=existing.id, platform=parsed.platform, source_id=None,
                source_url=parsed.original_url, is_primary=False,
            ))
            db.flush()
        if existing.trashed_at is not None:
            existing.trashed_at = None
            existing.revision += 1
            existing.updated_at = utcnow()
        if collection_ids or tags:
            current = get_item_detail(db, existing.id)
            patch = {}
            if collection_ids:
                patch["collection_ids"] = [entry["id"] for entry in current["collections"]] + collection_ids
            if tags:
                patch["tags"] = list(dict.fromkeys(current["tags"] + tags))
            return update_item(db, existing.id, patch), False
        return get_item_detail(db, existing.id), False

    item = LibraryItem(
        kind=parsed.kind,
        title=(title or "").strip()[:MAX_TITLE] or parsed.canonical_url or parsed.original_url,
        author=(author or "").strip()[:200],
        canonical_url=parsed.canonical_url,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(item)
    db.flush()

    db.add(
        ItemSource(
            item_id=item.id,
            platform=parsed.platform,
            source_id=parsed.source_id,
            source_url=parsed.original_url,
            is_primary=True,
        )
    )
    if collection_ids:
        _set_collections(db, item.id, collection_ids)
    if tags:
        _get_or_create_tags(db, item.id, tags)

    # Sessions here use autoflush=False; flush so the DTO query sees the new
    # sources, tags and collection links.
    db.flush()
    return get_item_detail(db, item.id), True


# --------------------------------------------------------------------------
# update
# --------------------------------------------------------------------------

def update_item(db: Session, item_id: str, patch: dict, *, expected_revision: int | None = None) -> dict:
    item = get_item(db, item_id)
    if expected_revision is not None and expected_revision != item.revision:
        raise LibraryError("revision_conflict", "内容已在别处更新，请刷新后重试", 409)

    editable = {"title", "author", "starred", "later", "trashed"}
    unknown = set(patch) - editable - {"tags", "collection_ids"}
    if unknown:
        raise LibraryError("field_not_editable", f"不支持修改字段：{', '.join(sorted(unknown))}", 400)

    if "title" in patch:
        title = (patch["title"] or "").strip()
        if not title:
            raise LibraryError("title_empty", "标题不能为空")
        item.title = title[:MAX_TITLE]
    if "author" in patch:
        item.author = (patch["author"] or "").strip()[:200]
    if "starred" in patch:
        item.starred = bool(patch["starred"])
    if "later" in patch:
        item.later = bool(patch["later"])
    if "trashed" in patch:
        item.trashed_at = utcnow() if patch["trashed"] else None

    if "tags" in patch:
        db.execute(ItemTag.__table__.delete().where(ItemTag.item_id == item.id))
        _get_or_create_tags(db, item.id, list(patch["tags"] or []))
    if "collection_ids" in patch:
        _set_collections(db, item.id, list(patch["collection_ids"] or []))

    item.revision += 1
    item.updated_at = utcnow()
    db.flush()
    return get_item_detail(db, item.id)


def save_progress(
    db: Session,
    item_id: str,
    *,
    position_seconds: float | None = None,
    anchor: dict | None = None,
    event_time: datetime | None = None,
) -> dict:
    item = get_item(db, item_id)
    if event_time is not None and event_time.tzinfo is not None:
        # The schema stores naive UTC; normalise before comparing or saving.
        event_time = event_time.astimezone(timezone.utc).replace(tzinfo=None)
    record = db.get(ItemProgress, item_id)
    if record is None:
        record = ItemProgress(item_id=item_id)
        db.add(record)
    elif event_time is not None and record.updated_at is not None:
        # Two devices may both report progress; the later explicit event wins so
        # an older tab cannot rewind the position.
        if event_time < record.updated_at:
            return {"item_id": item_id, "applied": False,
                    "position_seconds": record.position_seconds,
                    "anchor": json.loads(record.anchor or "{}"),
                    "updated_at": iso(record.updated_at)}
    if position_seconds is not None:
        value = max(0.0, float(position_seconds))
        if item.duration_seconds:
            value = min(value, float(item.duration_seconds))
        record.position_seconds = value
    if anchor is not None:
        record.anchor = json.dumps(anchor, ensure_ascii=False)[:4000]
    record.updated_at = event_time or utcnow()
    db.flush()
    return {"item_id": item_id, "applied": True, "position_seconds": record.position_seconds,
            "anchor": json.loads(record.anchor or "{}"), "updated_at": iso(record.updated_at)}


def save_personal_note(db: Session, item_id: str, content: str) -> dict:
    get_item(db, item_id)
    record = db.get(PersonalNote, item_id)
    if record is None:
        record = PersonalNote(item_id=item_id)
        db.add(record)
    record.content = content or ""
    record.updated_at = utcnow()
    db.flush()
    return {"item_id": item_id, "content": record.content, "updated_at": iso(record.updated_at)}


# --------------------------------------------------------------------------
# list
# --------------------------------------------------------------------------

def _encode_cursor(item: LibraryItem, date: datetime, rank: int = 0) -> str:
    payload = json.dumps({"c": iso(date), "i": item.id, "r": rank})
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, str, int]:
    padded = cursor + "=" * (-len(cursor) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        created = datetime.fromisoformat(str(payload["c"]).replace("Z", "+00:00")).replace(tzinfo=None)
        return created, str(payload["i"]), int(payload.get("r", 0))
    except (ValueError, KeyError, TypeError):
        raise LibraryError("invalid_cursor", "分页参数无效")


def _fts_available(db: Session) -> bool:
    if getattr(_fts_available, "_cached", None) is None:
        try:
            db.execute(text("SELECT 1 FROM library_search LIMIT 1"))
            _fts_available._cached = True
        except Exception:  # noqa: BLE001 - missing table means no index
            _fts_available._cached = False
    return _fts_available._cached


def _article_body_text(item_id: str) -> str:
    """Article snapshots live on disk; the index needs their text too."""
    try:
        from app.services import article_service

        article = article_service.load_article(item_id)
    except Exception:  # noqa: BLE001 - a broken snapshot must not block reindexing
        return ""
    if not article:
        return ""
    return " ".join(
        (block.get("text") or "").strip()
        for block in article.get("blocks") or []
        if block.get("type") != "image"
    )[:200_000]


def index_item_search(db: Session, item_id: str) -> None:
    """(Re)build the search row for one item, including article bodies."""
    if not _fts_available(db):
        return
    item = db.get(LibraryItem, item_id)
    if item is None:
        return
    transcript = db.get(Transcript, item_id)
    body = (transcript.full_text if transcript and transcript.full_text else "") or item.body_text or ""
    if not body:
        body = _article_body_text(item_id)
        if body:
            item.body_text = body
    note = " ".join(
        row.content for row in db.execute(
            select(NoteVersion).where(NoteVersion.item_id == item_id)
        ).scalars()
    )
    db.execute(text("DELETE FROM library_search WHERE item_id = :item_id"), {"item_id": item_id})
    db.execute(
        text(
            "INSERT INTO library_search(item_id, title, author, body, note) "
            "VALUES (:item_id, :title, :author, :body, :note)"
        ),
        {"item_id": item_id, "title": item.title or "", "author": item.author or "",
         "body": body, "note": note},
    )
    db.flush()


def reindex_search(db: Session) -> int:
    """Rebuild the FTS index from source tables.

    Triggers only cover new writes, so rows that existed before the index was
    created (or any drift after a restore) need an explicit rebuild. Cheap: it
    only touches the search table, which holds nothing but text copies.
    """
    if not _fts_available(db):
        return 0
    db.execute(text("DELETE FROM library_search"))
    item_ids = [row[0] for row in db.execute(select(LibraryItem.id)).all()]
    for item_id in item_ids:
        index_item_search(db, item_id)
    db.flush()
    return len(item_ids)


def search_ids(db: Session, query: str) -> set[str] | None:
    """Full-text ids when FTS5 exists, else None so callers fall back to LIKE."""
    query = (query or "").strip()
    # The trigram tokenizer needs at least three characters; shorter queries
    # fall back to LIKE so single-character search still works.
    if len(query) < 3 or not _fts_available(db):
        return None
    # Quote each token so user input cannot inject FTS syntax.
    tokens = [token for token in re.split(r"\s+", query) if token][:8]
    match = " AND ".join('"' + token.replace('"', '""') + '"' for token in tokens)
    try:
        rows = db.execute(
            text("SELECT item_id FROM library_search WHERE library_search MATCH :q"),
            {"q": match},
        ).all()
    except Exception:  # noqa: BLE001 - malformed query should not 500
        return None
    return {row[0] for row in rows}


def list_items(
    db: Session,
    *,
    q: str = "",
    kind: str = "",
    platform: str = "",
    collection_id: str = "",
    tag: str = "",
    archive_status: str = "",
    note_status: str = "",
    starred: bool | None = None,
    later: bool | None = None,
    in_progress: bool = False,
    trashed: bool = False,
    sort: str = "new",
    cursor: str = "",
    limit: int = 30,
) -> dict:
    limit = max(1, min(int(limit or 30), 100))
    stmt = select(LibraryItem)
    order_date = LibraryItem.created_at

    if trashed:
        stmt = stmt.where(LibraryItem.trashed_at.is_not(None))
    else:
        stmt = stmt.where(LibraryItem.trashed_at.is_(None))

    if kind:
        stmt = stmt.where(LibraryItem.kind == kind)
    if archive_status:
        stmt = stmt.where(LibraryItem.archive_status == archive_status)
    if note_status:
        stmt = stmt.where(LibraryItem.note_status == note_status)
    if in_progress:
        # "Continue watching/reading" must not depend on which page the item
        # happens to be on, so it is a server-side filter. Articles only have a
        # paragraph anchor, so an anchor counts as progress too.
        rows = db.execute(
            select(
                ItemProgress.item_id,
                ItemProgress.position_seconds,
                ItemProgress.anchor,
                LibraryItem.duration_seconds,
            ).join(LibraryItem, LibraryItem.id == ItemProgress.item_id)
        ).all()

        resumed: list[str] = []
        for item_id, position, anchor, duration in rows:
            has_anchor = bool(json.loads(anchor or "{}"))
            started = position is not None and float(position) > 5
            if not started and not has_anchor:
                continue
            if duration and position is not None and float(position) >= float(duration) - 5:
                continue  # finished: not "continue" material
            resumed.append(item_id)
        stmt = stmt.join(ItemProgress, ItemProgress.item_id == LibraryItem.id)
        stmt = stmt.where(LibraryItem.id.in_(resumed) if resumed else false())
        order_date = ItemProgress.updated_at

    if starred is not None:
        stmt = stmt.where(LibraryItem.starred.is_(starred))
    if later is not None:
        stmt = stmt.where(LibraryItem.later.is_(later))
    if platform:
        stmt = stmt.where(
            LibraryItem.id.in_(select(ItemSource.item_id).where(ItemSource.platform == platform))
        )
    if collection_id:
        stmt = stmt.where(
            LibraryItem.id.in_(
                select(ItemCollection.item_id).where(ItemCollection.collection_id == collection_id)
            )
        )
    if tag:
        stmt = stmt.where(
            LibraryItem.id.in_(
                select(ItemTag.item_id).join(Tag, Tag.id == ItemTag.tag_id).where(Tag.name == tag)
            )
        )
    if q.strip():
        needle = f"%{q.strip()[:200]}%"
        ids = search_ids(db, q)
        if ids is not None:
            # Indexed search covers title, author, transcript and notes.
            stmt = stmt.where(LibraryItem.id.in_(ids) if ids else false())
        else:
            # Short queries cannot use the trigram index; search the same
            # sources the index covers so 2-character Chinese words still work.
            stmt = stmt.where(
                LibraryItem.title.ilike(needle)
                | LibraryItem.author.ilike(needle)
                | LibraryItem.excerpt.ilike(needle)
                | LibraryItem.id.in_(
                    select(ItemTag.item_id).join(Tag, Tag.id == ItemTag.tag_id).where(Tag.name.ilike(needle))
                )
                | LibraryItem.id.in_(
                    select(Transcript.item_id).where(Transcript.full_text.ilike(needle))
                )
                | LibraryItem.body_text.ilike(needle)
                | LibraryItem.id.in_(
                    select(NoteVersion.item_id).where(NoteVersion.content.ilike(needle))
                )
            )

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    descending = sort != "old"
    query = q.strip()
    rank = case((LibraryItem.title.contains(query, autoescape=True), 0), else_=1) if query else None
    if rank is not None:
        stmt = stmt.order_by(rank)
    if descending:
        stmt = stmt.order_by(order_date.desc(), LibraryItem.id.desc())
    else:
        stmt = stmt.order_by(order_date.asc(), LibraryItem.id.asc())

    if cursor:
        date, last_id, last_rank = _decode_cursor(cursor)
        if descending:
            after = (order_date < date) | ((order_date == date) & (LibraryItem.id < last_id))
        else:
            after = (order_date > date) | ((order_date == date) & (LibraryItem.id > last_id))
        if rank is not None:
            after = (rank > last_rank) | ((rank == last_rank) & after)
        stmt = stmt.where(after)

    rows = db.execute(
        stmt.add_columns(order_date, rank if rank is not None else text("0")).limit(limit + 1)
    ).all()
    page = rows[:limit]
    items = dto_many(db, [item for item, _, _ in page])
    if query:
        matches = _search_matches(db, [item for item, _, _ in page], query)
        for item in items:
            item["search_match"] = matches.get(item["id"])
            if item["search_match"] is None:
                tag = next((tag for tag in item["tags"] if query.casefold() in tag.casefold()), None)
                if tag is not None:
                    item["search_match"] = {"source": "标签", "before": "", "text": tag, "after": ""}

    return {
        "items": items,
        "total": total,
        "next_cursor": _encode_cursor(*page[-1]) if len(rows) > limit else None,
    }


def _search_matches(db: Session, items: list[LibraryItem], query: str) -> dict:
    ids = [item.id for item in items]
    if not ids:
        return {}
    transcripts = dict(db.execute(
        select(Transcript.item_id, Transcript.full_text).where(Transcript.item_id.in_(ids))
    ).all())
    notes: dict[str, list[str]] = {}
    for item_id, content in db.execute(
        select(NoteVersion.item_id, NoteVersion.content)
        .where(NoteVersion.item_id.in_(ids)).order_by(NoteVersion.created_at.desc())
    ):
        notes.setdefault(item_id, []).append(content)
    result = {}
    needles = [query, *query.split()[:8]]
    for item in items:
        sources = [
            ("标题", item.title), ("作者", item.author), ("正文", item.body_text),
            ("逐字稿", transcripts.get(item.id)), ("摘要", item.excerpt),
            *(("笔记", note) for note in notes.get(item.id, [])),
        ]
        for source, content in sources:
            if not content:
                continue
            normalized = " ".join(content.split())
            match = re.search("|".join(re.escape(term) for term in needles), normalized, re.IGNORECASE)
            if not match:
                continue
            start, end = max(0, match.start() - 30), min(len(normalized), match.end() + 80)
            result[item.id] = {
                "source": source,
                "before": ("…" if start else "") + normalized[start:match.start()],
                "text": match.group(),
                "after": normalized[match.end():end] + ("…" if end < len(normalized) else ""),
            }
            break
    return result


def facets(db: Session) -> dict:
    def count(*conditions, trashed=False) -> int:
        stmt = select(func.count(LibraryItem.id))
        stmt = stmt.where(
            LibraryItem.trashed_at.is_not(None) if trashed else LibraryItem.trashed_at.is_(None)
        )
        for condition in conditions:
            stmt = stmt.where(condition)
        return int(db.execute(stmt).scalar_one())

    platforms = db.execute(
        select(ItemSource.platform, func.count(func.distinct(ItemSource.item_id)))
        .join(LibraryItem, LibraryItem.id == ItemSource.item_id)
        .where(LibraryItem.trashed_at.is_(None))
        .group_by(ItemSource.platform)
        .order_by(func.count(func.distinct(ItemSource.item_id)).desc())
    ).all()

    collection_rows = db.execute(
        select(Collection.id, Collection.name, func.count(ItemCollection.item_id))
        .outerjoin(ItemCollection, ItemCollection.collection_id == Collection.id)
        .outerjoin(
            LibraryItem,
            (LibraryItem.id == ItemCollection.item_id) & (LibraryItem.trashed_at.is_(None)),
        )
        .group_by(Collection.id, Collection.name, Collection.position)
        .order_by(Collection.position, Collection.name)
    ).all()

    tag_rows = db.execute(
        select(Tag.name, func.count(ItemTag.item_id))
        .join(ItemTag, ItemTag.tag_id == Tag.id)
        .join(LibraryItem, LibraryItem.id == ItemTag.item_id)
        .where(LibraryItem.trashed_at.is_(None))
        .group_by(Tag.name)
        .order_by(func.count(ItemTag.item_id).desc(), Tag.name)
        .limit(60)
    ).all()

    return {
        "total": count(),
        "starred": count(LibraryItem.starred.is_(True)),
        "later": count(LibraryItem.later.is_(True)),
        "archived": count(LibraryItem.archive_status == "ready"),
        "trashed": count(trashed=True),
        "platforms": [{"platform": p, "count": int(c)} for p, c in platforms],
        "collections": [
            {"id": cid, "name": name, "count": int(c or 0)} for cid, name, c in collection_rows
        ],
        "tags": [{"name": name, "count": int(c)} for name, c in tag_rows],
    }


# --------------------------------------------------------------------------
# collections
# --------------------------------------------------------------------------

def list_collections(db: Session) -> list[dict]:
    rows = db.execute(select(Collection).order_by(Collection.position, Collection.name)).scalars()
    counts = dict(
        db.execute(
            select(ItemCollection.collection_id, func.count(ItemCollection.item_id))
            .group_by(ItemCollection.collection_id)
        ).all()
    )
    return [
        {"id": row.id, "name": row.name, "position": row.position,
         "count": int(counts.get(row.id, 0)), "created_at": iso(row.created_at)}
        for row in rows
    ]


def create_collection(db: Session, name: str) -> dict:
    name = (name or "").strip()[:80]
    if not name:
        raise LibraryError("collection_name_empty", "请输入收藏夹名称")
    if db.execute(select(Collection).where(Collection.name == name)).scalar_one_or_none():
        raise LibraryError("collection_exists", "已经有同名收藏夹", 409)
    position = int(db.execute(select(func.coalesce(func.max(Collection.position), 0))).scalar_one()) + 1
    row = Collection(name=name, position=position)
    db.add(row)
    db.flush()
    return {"id": row.id, "name": row.name, "position": row.position, "count": 0,
            "created_at": iso(row.created_at)}


def rename_collection(db: Session, collection_id: str, name: str) -> dict:
    row = db.get(Collection, collection_id)
    if row is None:
        raise LibraryError("collection_not_found", "收藏夹不存在", 404)
    name = (name or "").strip()[:80]
    if not name:
        raise LibraryError("collection_name_empty", "请输入收藏夹名称")
    clash = db.execute(
        select(Collection).where(Collection.name == name, Collection.id != collection_id)
    ).scalar_one_or_none()
    if clash is not None:
        raise LibraryError("collection_exists", "已经有同名收藏夹", 409)
    row.name = name
    db.flush()
    return {"id": row.id, "name": row.name, "position": row.position}


def delete_collection(db: Session, collection_id: str) -> None:
    row = db.get(Collection, collection_id)
    if row is None:
        raise LibraryError("collection_not_found", "收藏夹不存在", 404)
    # Deleting a folder never deletes content; it only detaches the grouping.
    db.execute(ItemCollection.__table__.delete().where(ItemCollection.collection_id == collection_id))
    db.delete(row)
    db.flush()


# --------------------------------------------------------------------------
# annotations (article highlights)
# --------------------------------------------------------------------------

def list_annotations(db: Session, item_id: str) -> list[dict]:
    rows = db.execute(
        select(Annotation).where(Annotation.item_id == item_id).order_by(Annotation.created_at)
    ).scalars()
    return [_annotation_dto(row) for row in rows]


def add_annotation(
    db: Session,
    item_id: str,
    *,
    block_id: str,
    quote: str = "",
    note: str = "",
    char_start: int = 0,
    char_end: int = 0,
    context_before: str = "",
    context_after: str = "",
) -> dict:
    get_item(db, item_id)
    block_id = (block_id or "").strip()[:32]
    if not block_id:
        raise LibraryError("block_required", "缺少段落标识")
    existing = db.execute(
        select(Annotation).where(Annotation.item_id == item_id, Annotation.block_id == block_id)
    ).scalars().first()
    if existing is not None:
        existing.quote = (quote or existing.quote)[:2000]
        existing.note = (note or existing.note)[:2000]
        existing.char_start = int(char_start or existing.char_start or 0)
        existing.char_end = int(char_end or existing.char_end or 0)
        existing.context_before = (context_before or existing.context_before or "")[:400]
        existing.context_after = (context_after or existing.context_after or "")[:400]
        db.flush()
        return _annotation_dto(existing)

    row = Annotation(
        item_id=item_id, kind="block", block_id=block_id,
        quote=(quote or "")[:2000], note=(note or "")[:2000],
        char_start=int(char_start or 0), char_end=int(char_end or 0),
        context_before=(context_before or "")[:400], context_after=(context_after or "")[:400],
    )
    db.add(row)
    db.flush()
    return _annotation_dto(row)


def _annotation_dto(row: Annotation) -> dict:
    return {
        "id": row.id,
        "kind": row.kind,
        "block_id": row.block_id,
        "quote": row.quote,
        "note": row.note,
        "char_start": row.char_start,
        "char_end": row.char_end,
        "context_before": row.context_before,
        "context_after": row.context_after,
        "created_at": iso(row.created_at),
    }


def delete_annotation(db: Session, item_id: str, annotation_id: str) -> None:
    row = db.get(Annotation, annotation_id)
    if row is None or row.item_id != item_id:
        raise LibraryError("annotation_not_found", "标记不存在", 404)
    db.delete(row)
    db.flush()


# --------------------------------------------------------------------------
# bulk operations
# --------------------------------------------------------------------------

BULK_ACTIONS = {"trash", "restore", "star", "later", "add_collection", "remove_collection"}
MAX_BULK = 200


def bulk_update(db: Session, item_ids: list[str], action: str, collection_id: str = "") -> dict:
    if action not in BULK_ACTIONS:
        raise LibraryError("action_unsupported", f"不支持的批量操作：{action}")
    ids = list(dict.fromkeys(item_ids))[:MAX_BULK]
    if not ids:
        raise LibraryError("empty_selection", "请先选择内容")
    if action in ("add_collection", "remove_collection") and not collection_id:
        raise LibraryError("collection_required", "请选择收藏夹")
    if action == "add_collection" and db.get(Collection, collection_id) is None:
        raise LibraryError("collection_not_found", "收藏夹不存在", 404)

    items = db.execute(select(LibraryItem).where(LibraryItem.id.in_(ids))).scalars().all()
    if not items:
        raise LibraryError("item_not_found", "收藏不存在", 404)

    now = utcnow()
    for item in items:
        if action == "trash":
            item.trashed_at = now
        elif action == "restore":
            item.trashed_at = None
        elif action == "star":
            item.starred = True
        elif action == "later":
            item.later = True
        elif action == "add_collection":
            exists = db.get(ItemCollection, {"item_id": item.id, "collection_id": collection_id})
            if exists is None:
                db.add(ItemCollection(item_id=item.id, collection_id=collection_id))
        elif action == "remove_collection":
            db.execute(
                ItemCollection.__table__.delete().where(
                    ItemCollection.item_id == item.id,
                    ItemCollection.collection_id == collection_id,
                )
            )
        item.revision += 1
        item.updated_at = now
    db.flush()
    return {"updated": len(items), "action": action, "item_ids": [item.id for item in items]}


# --------------------------------------------------------------------------
# library preferences (non-sensitive defaults)
# --------------------------------------------------------------------------

DEFAULT_PREFERENCES = {
    "archive_on_collect": True,
    "note_on_collect": False,
    "note_style": "",
    # Which model notes use by default; empty means "first configured provider".
    "note_provider_id": "",
    "note_model_name": "",
}


def read_preferences(db: Session) -> dict:
    row = db.get(LibrarySetting, "preferences")
    if row is None:
        return dict(DEFAULT_PREFERENCES)
    try:
        stored = json.loads(row.value) or {}
    except ValueError:
        return dict(DEFAULT_PREFERENCES)
    return {**DEFAULT_PREFERENCES, **{k: v for k, v in stored.items() if k in DEFAULT_PREFERENCES}}


def write_preferences(db: Session, patch: dict) -> dict:
    current = read_preferences(db)
    for key, value in patch.items():
        if key not in DEFAULT_PREFERENCES:
            continue
        if key in ("archive_on_collect", "note_on_collect"):
            current[key] = bool(value)
        else:
            current[key] = str(value or "")[:120]
    row = db.get(LibrarySetting, "preferences")
    if row is None:
        row = LibrarySetting(key="preferences")
        db.add(row)
    row.value = json.dumps(current, ensure_ascii=False)
    row.updated_at = utcnow()
    db.flush()
    return current
