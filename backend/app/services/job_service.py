"""Durable job queue for archiving.

State lives in SQLite, not in memory: a restarted process picks up where it
left off, an expired lease is reclaimed instead of hanging forever, and a
cancelled or failed job never drags the item's other states with it.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
import os
import socket
import traceback
import threading

import requests
import time

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.db.engine import SessionLocal
from app.db.models.library import Asset, ItemSource, Job, LibraryItem, utcnow
from app.services import (
    archive_service,
    article_service,
    note_service,
    storage,
    transcript_service,
    wechat_article,
    xiaohongshu,
)
from app.utils.logger import get_logger
from app.services.processing_progress import reporting, report
from app.services.ingestion_service import xhs_canonical_url

logger = get_logger(__name__)

LEASE_SECONDS = int(os.getenv("LIBRARY_JOB_LEASE_SECONDS", "900"))
POLL_SECONDS = float(os.getenv("LIBRARY_JOB_POLL_SECONDS", "1.5"))
OWNER = f"{socket.gethostname()}:{os.getpid()}"

ACTIVE_STATUSES = ("queued", "running")
_XHS_ARCHIVE_LOCK = threading.Lock()

STATUS_FIELDS = {
    "archive": "archive_status",
    "transcript": "transcript_status",
    "note": "note_status",
}


def _set_status(item: LibraryItem, kind: str, value: str) -> None:
    field = STATUS_FIELDS.get(kind, "archive_status")
    setattr(item, field, value)


def _get_status(item: LibraryItem, kind: str) -> str:
    return getattr(item, STATUS_FIELDS.get(kind, "archive_status"), "none")


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.isoformat().replace("+00:00", "Z")


def job_dto(job: Job) -> dict:
    try:
        progress = json.loads(job.payload or "{}").get("_progress") or {}
    except (ValueError, TypeError):
        progress = {}
    return {
        "progress": progress,
        "id": job.id,
        "item_id": job.item_id,
        "kind": job.kind,
        "status": job.status,
        "stage": job.stage,
        "attempts": job.attempts,
        "max_attempts": job.max_attempts,
        "error_code": job.error_code,
        "error_message": job.error_message,
        "cancel_requested": bool(job.cancel_requested),
        "created_at": _iso(job.created_at),
        "started_at": _iso(job.started_at),
        "finished_at": _iso(job.finished_at),
    }


# --------------------------------------------------------------------------
# queue API (called from request handlers)
# --------------------------------------------------------------------------

def active_job(db: Session, item_id: str, kind: str) -> Job | None:
    return db.execute(
        select(Job)
        .where(Job.item_id == item_id, Job.kind == kind, Job.status.in_(ACTIVE_STATUSES))
        .order_by(Job.created_at.desc())
    ).scalars().first()


def enqueue_archive(db: Session, item_id: str, payload: dict | None = None) -> tuple[Job, bool]:
    """Idempotent: an item already queued or running reuses the same job."""
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise ValueError("item_not_found")

    existing = active_job(db, item_id, "archive")
    if existing is not None:
        return existing, False

    job = Job(item_id=item_id, kind="archive", status="queued", stage="queued",
              payload=json.dumps(payload or {}, ensure_ascii=False))
    db.add(job)
    item.archive_status = "queued"
    item.updated_at = utcnow()
    db.flush()
    return job, True


def _is_xhs(db: Session, item_id: str) -> bool:
    return db.execute(select(ItemSource.id).where(
        ItemSource.item_id == item_id, ItemSource.platform == xiaohongshu.PLATFORM
    ).limit(1)).scalar_one_or_none() is not None


def enqueue_transcript(db: Session, item_id: str, *, num_speakers: int | None = None) -> tuple[Job, bool]:
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise ValueError("item_not_found")
    existing = active_job(db, item_id, "transcript")
    if existing is not None:
        return existing, False
    payload = {"num_speakers": num_speakers} if num_speakers is not None else {}
    if _is_xhs(db, item_id) and item.archive_status != "ready":
        archive, _ = enqueue_archive(db, item_id)
        payload["depends_on"] = [archive.id]
    job = Job(item_id=item_id, kind="transcript", status="queued", stage="queued",
              payload=json.dumps(payload))
    db.add(job)
    item.transcript_status = "queued"
    item.updated_at = utcnow()
    db.flush()
    return job, True


def enqueue_note(db: Session, item_id: str, payload: dict) -> tuple[Job, bool]:
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise ValueError("item_not_found")
    existing = active_job(db, item_id, "note")
    if existing is not None:
        return existing, False
    payload = _note_dependencies(db, item, payload)
    job = Job(item_id=item_id, kind="note", status="queued", stage="queued",
              payload=json.dumps(payload, ensure_ascii=False))
    db.add(job)
    item.note_status = "queued"
    item.updated_at = utcnow()
    db.flush()
    return job, True


def _note_dependencies(db: Session, item: LibraryItem, payload: dict) -> dict:
    """Persist prerequisite job IDs, so ordering survives process restarts."""
    from app.db.models.library import Transcript

    payload = {**payload}
    payload.pop("depends_on", None)
    transcript = db.get(Transcript, item.id)
    is_xhs = _is_xhs(db, item.id)
    if transcript is not None and (transcript.full_text.strip() or (is_xhs and item.transcript_status == "ready")):
        return payload
    if is_xhs and item.archive_status != "ready":
        dependency, _ = enqueue_archive(db, item.id)
        payload["depends_on"] = [dependency.id]
    elif item.kind == "video":
        dependency, _ = enqueue_transcript(db, item.id)
        payload["depends_on"] = [dependency.id]
    elif item.kind == "article" and not article_service.load_article(item.id):
        dependency, _ = enqueue_archive(db, item.id)
        payload["depends_on"] = [dependency.id]
    return payload


def _terminal(db: Session, job: Job, status: str, code: str = "", message: str = "") -> None:
    """Finalize a job in the caller's transaction, including its item state."""
    job.status = status
    job.stage = status
    job.error_code = code
    job.error_message = message
    job.finished_at = utcnow()
    job.lease_owner = None
    job.lease_expires_at = None
    item = db.get(LibraryItem, job.item_id)
    if item is not None:
        target = status
        if job.kind == "note" and note_service.latest_note(db, item.id):
            target = "ready"
        elif _get_status(item, job.kind) == "ready":
            target = "ready"
        _set_status(item, job.kind, target)
        item.updated_at = utcnow()
    db.flush()


def request_cancel(db: Session, job_id: str) -> Job:
    job = db.get(Job, job_id)
    if job is None:
        raise ValueError("job_not_found")
    if job.status not in ACTIVE_STATUSES:
        raise ValueError("job_not_active")
    job.cancel_requested = True
    if job.status == "queued":
        _terminal(db, job, "canceled")
    db.flush()
    return job


def retry_job(db: Session, job_id: str) -> Job:
    job = db.get(Job, job_id)
    if job is None:
        raise ValueError("job_not_found")
    if job.status not in ("failed", "canceled"):
        raise ValueError("job_not_retryable")
    if job.attempts >= job.max_attempts:
        raise ValueError("attempts_exhausted")
    _requeue(db, job)
    if job.kind in ("archive", "transcript") and active_job(db, job.item_id, "note") is None:
        latest_note = db.execute(
            select(Job).where(Job.item_id == job.item_id, Job.kind == "note")
            .order_by(Job.created_at.desc()).limit(1)
        ).scalar_one_or_none()
        if (latest_note is not None and latest_note.status == "failed"
                and latest_note.error_code == "dependency_failed"
                and latest_note.attempts < latest_note.max_attempts
                and job.id in json.loads(latest_note.payload or "{}").get("depends_on", [])):
            _requeue(db, latest_note)
    return job


def _requeue(db: Session, job: Job) -> None:
    job.status = "queued"
    job.stage = "queued"
    job.error_code = ""
    job.error_message = ""
    job.cancel_requested = False
    job.lease_owner = None
    job.lease_expires_at = None
    job.finished_at = None
    job.started_at = None
    payload = json.loads(job.payload or "{}")
    payload.pop("_progress", None)
    job.payload = json.dumps(payload, ensure_ascii=False)
    item = db.get(LibraryItem, job.item_id)
    if item is not None:
        if job.kind == "note":
            job.payload = json.dumps(_note_dependencies(db, item, payload), ensure_ascii=False)
        elif job.kind == "transcript" and _is_xhs(db, item.id):
            payload.pop("depends_on", None)
            if item.archive_status != "ready":
                archive, _ = enqueue_archive(db, item.id)
                payload["depends_on"] = [archive.id]
            job.payload = json.dumps(payload)
        _set_status(item, job.kind, "queued")
        item.updated_at = utcnow()
    db.flush()


def list_jobs(db: Session, item_id: str = "", limit: int = 50, current: bool = False) -> list[Job]:
    stmt = select(Job)
    if item_id:
        stmt = stmt.where(Job.item_id == item_id)
    if current:
        ranked = stmt.with_only_columns(
            Job.id,
            func.row_number().over(
                partition_by=(Job.item_id, Job.kind),
                order_by=(
                    case((Job.status.in_(ACTIVE_STATUSES), 0), else_=1),
                    Job.created_at.desc(), Job.id.desc(),
                ),
            ).label("rank"),
        ).subquery()
        stmt = stmt.join(ranked, Job.id == ranked.c.id).where(ranked.c.rank == 1)
    stmt = stmt.order_by(Job.created_at.desc(), Job.id.desc()).limit(min(max(limit, 1), 200))
    return list(db.execute(stmt).scalars())


def queue_view(db: Session, tab: str, offset: int, limit: int) -> dict:
    """Group the current tasks by content, independently of history length."""
    available = select(Job).join(LibraryItem, Job.item_id == LibraryItem.id).where(
        LibraryItem.trashed_at.is_(None)
    )
    ranked = (
        available.with_only_columns(Job.id, func.row_number().over(
            partition_by=(Job.item_id, Job.kind),
            order_by=(Job.created_at.desc(), Job.id.desc()),
        ).label("rank"))
        .subquery()
    )
    groups = {
        "active": available.where(Job.status.in_(ACTIVE_STATUSES)),
        "attention": available.join(ranked, Job.id == ranked.c.id).where(
            ranked.c.rank == 1, Job.status.in_(("failed", "canceled")),
        ),
        "history": available.where(Job.status == "ready"),
    }
    counts = {
        name: db.scalar(select(func.count()).select_from(query.subquery())) or 0
        for name, query in groups.items()
    }
    query = groups[tab]
    last_job = func.max(Job.created_at)
    page = db.execute(
        query.with_only_columns(Job.item_id, last_job)
        .group_by(Job.item_id).order_by(last_job.desc(), Job.item_id.desc())
        .offset(offset).limit(limit + 1)
    ).all()
    ids = [item_id for item_id, _ in page[:limit]]
    jobs = db.execute(
        query.add_columns(LibraryItem.title).where(Job.item_id.in_(ids))
        .order_by(Job.created_at.desc(), Job.id.desc())
    ).all()
    by_item: dict[str, list[dict]] = {}
    for job, title in jobs:
        by_item.setdefault(job.item_id, []).append({**job_dto(job), "item_title": title})
    return {
        "jobs": [job for item_id in ids for job in by_item.get(item_id, [])],
        "counts": counts,
        "next_offset": offset + limit if len(page) > limit else None,
    }


# --------------------------------------------------------------------------
# worker
# --------------------------------------------------------------------------

def _claim(db: Session) -> Job | None:
    now = utcnow()

    # Repair cancellation flags left queued by earlier versions as well.
    for canceled in db.execute(select(Job).where(Job.status == "queued", Job.cancel_requested.is_(True))).scalars():
        _terminal(db, canceled, "canceled")

    # Reclaim a lease whose owner died. The item stays in "running" until the
    # new attempt writes its own outcome, so the UI never flickers to "none".
    stale = db.execute(
        select(Job).where(
            Job.status == "running",
            Job.lease_expires_at.is_not(None),
            Job.lease_expires_at < now,
        )
    ).scalars().first()
    if stale is not None:
        stale.status = "queued"
        stale.stage = "retrying"
        stale.lease_owner = None
        stale.lease_expires_at = None
        db.flush()

    # A crashed running job might have received cancellation before restart.
    if stale is not None and stale.cancel_requested:
        _terminal(db, stale, "canceled")

    candidates = db.execute(
        select(Job)
        .where(Job.status == "queued", Job.cancel_requested.is_(False))
        .order_by(case((Job.kind == "transcript", 0), (Job.kind == "note", 1), else_=2), Job.created_at.asc())
    ).scalars().all()
    job = None
    for candidate in candidates:
        payload = json.loads(candidate.payload or "{}")
        # Heal pre-upgrade note jobs which never had prerequisites attached.
        if candidate.kind == "note" and "depends_on" not in payload:
            item = db.get(LibraryItem, candidate.item_id)
            if item is not None:
                payload = _note_dependencies(db, item, payload)
                candidate.payload = json.dumps(payload, ensure_ascii=False)
        dependencies = [db.get(Job, key) for key in payload.get("depends_on", [])]
        if any(dep is None or dep.status in ("failed", "canceled") for dep in dependencies):
            _terminal(db, candidate, "failed", "dependency_failed", "前置内容处理未完成，请重试此任务")
            continue
        if any(dep.status != "ready" for dep in dependencies):
            candidate.stage = "waiting_dependencies"
            continue
        if candidate.kind == "note" and any(dep.kind == "archive" for dep in dependencies):
            item = db.get(LibraryItem, candidate.item_id)
            if item is not None and item.kind == "video" and _is_xhs(db, item.id):
                payload = _note_dependencies(db, item, payload)
                candidate.payload = json.dumps(payload, ensure_ascii=False)
                if payload.get("depends_on"):
                    candidate.stage = "waiting_dependencies"
                    continue
        # A Douyin share has one combined stream. Wait for an existing archive
        # to release it, but still run ASR independently if archiving fails.
        if candidate.kind == "transcript" and db.scalar(
            select(Job.id).join(ItemSource, ItemSource.item_id == Job.item_id).where(
                Job.item_id == candidate.item_id, Job.kind == "archive", Job.status.in_(ACTIVE_STATUSES),
                ItemSource.platform == "douyin", ItemSource.is_primary.is_(True),
            ).limit(1)
        ):
            candidate.stage = "waiting_dependencies"
            continue
        job = candidate
        break
    if job is None:
        return None

    job.status = "running"
    job.stage = "downloading"
    job.attempts += 1
    job.started_at = job.started_at or now
    job.lease_owner = OWNER
    job.lease_expires_at = now + timedelta(seconds=LEASE_SECONDS)
    item = db.get(LibraryItem, job.item_id)
    if item is not None:
        _set_status(item, job.kind, "running")
        item.updated_at = now
    db.flush()
    return job


def _set_stage(job_id: str, stage: str, status: str | None = None) -> None:
    """Update the job stage and, if asked, this job kind's item status column."""
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        job.stage = stage
        job.lease_expires_at = utcnow() + timedelta(seconds=LEASE_SECONDS)
        if status:
            item = db.get(LibraryItem, job.item_id)
            if item is not None:
                _set_status(item, job.kind, status)
                item.updated_at = utcnow()
        db.commit()


def _apply_metadata(db, item, metadata):
    if not metadata or item is None:
        return
    changed = False
    title = (metadata.get("title") or "").strip()
    if title and (not item.title or item.title.startswith(("http://", "https://"))):
        item.title = title[:500]
        changed = True
    if not item.author and metadata.get("author"):
        item.author = metadata["author"][:200]
        changed = True
    if not item.excerpt and metadata.get("excerpt"):
        item.excerpt = metadata["excerpt"][:180]
        changed = True
    if not item.duration_seconds and metadata.get("duration"):
        item.duration_seconds = float(metadata["duration"])
        changed = True
    if changed:
        item.updated_at = utcnow()
        from app.services.library_service import index_item_search
        db.flush()
        index_item_search(db, item.id)


def _refresh_metadata(job_id, item_id, platform, url, scratch):
    # Douyin returns metadata and the media URL together, including for ASR-only jobs.
    if platform == "douyin":
        return
    with SessionLocal() as db:
        item = db.get(LibraryItem, item_id)
        needs_title = item is not None and (not item.title or item.title.startswith(("http://", "https://")))
    if not needs_title:
        return
    report("reading_metadata", message="正在读取视频标题、作者和时长")
    try:
        metadata = archive_service.fetch_metadata(platform, url, scratch)
        with SessionLocal() as db:
            _apply_metadata(db, db.get(LibraryItem, item_id), metadata)
            db.commit()
    except Exception:
        logger.info("video metadata unavailable; processing continues for %s", item_id)


def _progress_sink(job_id):
    last_write = 0.0
    last_stage = None
    last_download_log = float("-inf")
    last_format = None

    def update(stage, details):
        nonlocal last_write, last_stage, last_download_log, last_format
        now = time.monotonic()
        if (stage == last_stage and now - last_write < 1
                and not details.get("download_finished")
                and not (stage == "transcribing" and details.get("percent") == 100)):
            return
        last_write, last_stage = now, stage
        with SessionLocal() as db:
            job = db.get(Job, job_id)
            if job is None or job.status != "running":
                return
            metadata = details.pop("metadata", None)
            if metadata:
                _apply_metadata(db, db.get(LibraryItem, job.item_id), metadata)
            payload = json.loads(job.payload or "{}")
            payload["_progress"] = {"stage": stage, **details}
            job.payload = json.dumps(payload, ensure_ascii=False)
            job.stage = stage
            job.lease_expires_at = utcnow() + timedelta(seconds=LEASE_SECONDS)
            db.commit()
        if stage in ("retrying_asr", "asr_failed"):
            logger.warning(
                "job %s %s offset=%s duration=%s reason=%s retry=%s delay=%s",
                job_id, stage, details.get("offset_seconds"), details.get("chunk_seconds"),
                details.get("reason"), details.get("retry"), details.get("retry_delay"),
            )
        if stage in ("checking_cdn", "switching_cdn", "cdn_fallback"):
            logger.info("job %s %s cdn=%s next_cdn=%s bytes=%s/%s speed_Bps=%s",
                        job_id, stage, details.get("cdn"), details.get("next_cdn"),
                        details.get("downloaded_bytes"), details.get("total_bytes"), details.get("speed"))
        if stage == "downloading" and details.get("downloaded_bytes"):
            format_id = details.get("format_id")
            if format_id != last_format or now - last_download_log >= 30 or details.get("download_finished"):
                logger.info(
                    "job %s download format=%s cdn=%s bytes=%s/%s speed_Bps=%s eta_s=%s",
                    job_id, format_id, details.get("cdn"), details["downloaded_bytes"],
                    details.get("total_bytes"), details.get("speed"), details.get("eta"),
                )
                last_download_log, last_format = now, format_id
    return update


def _cancelled(job_id: str) -> bool:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        return bool(job and job.cancel_requested)


def execute_archive(job_id: str) -> None:
    """Blocking worker body; safe to run in a thread."""
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        item = db.get(LibraryItem, job.item_id)
        if item is None:
            job.status = "failed"
            job.error_code = "item_missing"
            job.error_message = "收藏已被删除"
            job.finished_at = utcnow()
            db.commit()
            return
        source = db.execute(
            select(ItemSource).where(ItemSource.item_id == item.id).order_by(ItemSource.is_primary.desc())
        ).scalars().first()
        platform = source.platform if source else ""
        url = (source.source_url if source else item.canonical_url) or item.canonical_url
        title = item.title
        expected_duration = item.duration_seconds
        try:
            job_payload = json.loads(job.payload or "{}")
        except ValueError:
            job_payload = {}
        item_id = item.id
        kind = item.kind
        cancel = bool(job.cancel_requested)

    if cancel:
        _finish(job_id, "canceled", stage="canceled")
        return

    scratch = storage.work_dir(job_id)
    try:
        if platform == xiaohongshu.PLATFORM:
            with _XHS_ARCHIVE_LOCK:
                if _cancelled(job_id):
                    _finish(job_id, "canceled", stage="canceled")
                else:
                    _archive_xhs(job_id, item_id, scratch, job_payload.get("max_height"))
            return
        if kind == "article":
            _archive_article(job_id, item_id, url, platform, title)
            return
        if kind == "link":
            raise archive_service.ArchiveError(
                "source_unsupported", "这条收藏只保存了链接，没有可归档的正文", retryable=False
            )

        archive_service.ensure_archivable(platform)

        # Restart-safety: an already published archive is verified, not re-fetched.
        reused = archive_service.existing_archive(item_id, expected_duration)
        if reused is not None:
            _publish_records(job_id, item_id, reused, platform, url, title)
            return

        _refresh_metadata(job_id, item_id, platform, url, scratch)
        _set_stage(job_id, "downloading", "running")
        downloaded = archive_service.download_media(
            platform, url, scratch, max_height=job_payload.get("max_height") or None, item_id=item_id,
        )
        metadata = scratch / "source.json"
        source_info = {}
        if metadata.is_file():
            source_info = json.loads(metadata.read_text())
            if expected_duration is None:
                expected_duration = source_info.get("duration")
            with SessionLocal() as db:
                current = db.get(LibraryItem, item_id)
                _apply_metadata(db, current, source_info)
                title = current.title if current else title
                db.commit()
        if _cancelled(job_id):
            _finish(job_id, "canceled", stage="canceled")
            return

        _set_stage(job_id, "verifying", "verifying")
        media = archive_service.validate_media(
            downloaded, expected_duration,
            douyin_watermarked=platform == "douyin" and source_info.get("douyin_watermarked") is True,
        )
        if _cancelled(job_id):
            _finish(job_id, "canceled", stage="canceled")
            return

        published = archive_service.publish(
            item_id,
            downloaded,
            media=media,
            source={"platform": platform, "source_url": url, "title": title},
        )
        _publish_records(job_id, item_id, published, platform, url, title)
    except (archive_service.ArchiveError, article_service.ArticleError) as exc:
        logger.warning(f"archive job {job_id} failed: {exc.code} {exc.message}")
        _finish(job_id, "failed", stage="failed", code=exc.code, message=exc.message,
                archive_status="failed",
                source_status="xhs_restricted" if exc.code == "xhs_access_restricted"
                else getattr(exc, "source_status", None))
    except Exception as exc:  # noqa: BLE001 - a worker must never die silently
        logger.error(f"archive job {job_id} crashed: {exc}\n{traceback.format_exc()}")
        _finish(job_id, "failed", stage="failed", code="internal_error",
                message="归档过程出现未预期错误", archive_status="failed")
    finally:
        storage.remove_work_dir(job_id)


def _archive_xhs(job_id: str, item_id: str, scratch, max_height: int | None) -> None:
    with SessionLocal() as db:
        sources = db.execute(select(ItemSource.source_url).where(
            ItemSource.item_id == item_id, ItemSource.platform == xiaohongshu.PLATFORM
        ).order_by(ItemSource.created_at.desc(), ItemSource.is_primary.asc())).scalars().all()
        item = db.get(LibraryItem, item_id)
        if item is None:
            return
        canonical, title, kind = item.canonical_url, item.title, item.kind

    if kind == "video" and (reused := archive_service.existing_archive(item_id, None)):
        _publish_records(job_id, item_id, reused, xiaohongshu.PLATFORM, canonical, title)
        return
    scratch.mkdir(parents=True, exist_ok=True)
    _set_stage(job_id, "fetching", "running")

    def cancelled():
        return _cancelled(job_id)

    with requests.Session() as session:
        failure = None
        for url in sources[:2]:
            if cancelled():
                _finish(job_id, "canceled", stage="canceled")
                return
            try:
                note = xiaohongshu.fetch_note(session, url)
                break
            except article_service.ArticleError as exc:
                if not exc.retryable:
                    raise
                failure = exc
        else:
            raise failure or article_service.ArticleError("xhs_not_a_note", "请分享单篇小红书笔记链接")

        canonical = xhs_canonical_url(note.note_id)
        _set_stage(job_id, "downloading", "running")
        if note.kind == "article":
            article, extra, images = xiaohongshu.archive_article(session, note, item_id, scratch, cancelled)
        else:
            result = xiaohongshu.download_video(
                session, note, scratch, max_height or storage.archive_max_height(), cancelled,
            )
        if cancelled():
            _finish(job_id, "canceled", stage="canceled")
            return

    source = {"platform": xiaohongshu.PLATFORM, "source_url": canonical, "title": note.title}
    _set_stage(job_id, "verifying", "verifying")
    if note.kind == "article":
        published = article_service.publish_article(
            item_id, article, source, extra=extra, min_text_chars=0, local_images=images,
        )
        _publish_article_records(job_id, item_id, published, note.title, xhs_note=note)
    else:
        path, media = result
        published = archive_service.publish(item_id, path, media=media, source={**source, "description": note.description})
        _publish_records(job_id, item_id, published, xiaohongshu.PLATFORM, canonical, note.title, xhs_note=note)


def _record_xhs_identity(db: Session, item: LibraryItem, note: xiaohongshu.Note) -> None:
    item.kind = note.kind
    canonical = xhs_canonical_url(note.note_id)
    owner = db.execute(select(ItemSource).where(
        ItemSource.platform == xiaohongshu.PLATFORM, ItemSource.source_id == note.note_id
    )).scalar_one_or_none()
    if owner is None:
        primary = db.execute(select(ItemSource).where(
            ItemSource.item_id == item.id, ItemSource.platform == xiaohongshu.PLATFORM,
            ItemSource.is_primary.is_(True),
        )).scalars().first()
        if primary is not None:
            primary.source_id = note.note_id
        item.canonical_url = canonical
    elif owner.item_id == item.id:
        item.canonical_url = canonical
    if note.kind == "video":
        item.body_text = note.description[:200_000]
        _apply_metadata(db, item, {"title": note.title, "author": note.author, "excerpt": note.description})


def _archive_article(job_id: str, item_id: str, url: str, platform: str, title: str) -> None:
    """Fetch → extract → localise images → publish a structured snapshot."""
    _set_stage(job_id, "fetching", "running")
    final_url, html = article_service.fetch_html(url)
    if _cancelled(job_id):
        _finish(job_id, "canceled", stage="canceled")
        return

    _set_stage(job_id, "extracting", "running")
    extracted, extra, threshold = _extract_article_by_source(html, final_url)
    if _cancelled(job_id):
        _finish(job_id, "canceled", stage="canceled")
        return

    _set_stage(job_id, "verifying", "verifying")
    published = article_service.publish_article(
        item_id,
        extracted,
        {"platform": platform or "web", "source_url": url},
        extra=extra,
        min_text_chars=threshold,
    )
    _publish_article_records(job_id, item_id, published, title)


def _publish_article_records(job_id, item_id, published, title, *, xhs_note=None):
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        item = db.get(LibraryItem, item_id)
        if job is None or item is None:
            return
        if xhs_note is not None:
            _record_xhs_identity(db, item, xhs_note)
        article = published["article"]
        # create_item stores the URL as a placeholder title until the page is
        # fetched, so a URL-shaped title is not a real user choice.
        stored_title = (item.title or "").strip()
        if not stored_title or stored_title.startswith(("http://", "https://")):
            item.title = (article.get("title") or stored_title or item.canonical_url)[:500]
        if not (item.author or "").strip():
            item.author = (article.get("author") or "")[:200]
        item.reading_seconds = article["reading_seconds"]
        if not (item.excerpt or "").strip():
            first_paragraph = next(
                (b.get("text") or "" for b in article["blocks"] if b.get("type") == "paragraph"),
                "",
            )
            item.excerpt = first_paragraph.strip()[:180]
        item.body_text = " ".join(
            (block.get("text") or "").strip()
            for block in article["blocks"]
            if block.get("type") != "image"
        )[:200_000]
        item.archive_status = "ready"
        item.source_status = "accessible"
        item.updated_at = utcnow()
        _upsert_asset(db, item_id, "article", published["path"], {"blocks": len(article["blocks"])})
        from app.services.library_service import index_item_search

        index_item_search(db, item_id)
        job.status = "ready"
        job.stage = "ready"
        job.error_code = ""
        job.finished_at = utcnow()
        job.lease_owner = None
        job.lease_expires_at = None
        db.commit()
    logger.info(f"article job {job_id} → ready ({title[:40]})")


def _extract_article_by_source(html: str, final_url: str):
    """Pick the extractor for the page we actually landed on.

    WeChat gets its own extractor because the domain's failure modes are the
    inverse of a normal site: the body is in a fixed container, but a third of
    the links are platform error pages served with HTTP 200 and another third
    have no body DOM at all. The decision is made from the final URL, so a post
    that redirects off the WeChat host falls back to the generic extractor.
    Returns ``(extracted, extra_metadata, threshold)``.
    """
    if wechat_article.is_wechat_url(final_url):
        article = wechat_article.extract(html, final_url)
        extra = {
            "kind": article.kind,
            "heading_source": article.heading_source,
            "account": article.account,
            "published_at": article.published_at,
        }
        # A text share's whole body can be 13 characters; only the blocks matter.
        threshold = 0 if article.kind in ("short", "image_only") else None
        return article, extra, threshold
    return article_service.extract(html, final_url), None, None


def _publish_records(job_id: str, item_id: str, published: dict, platform: str, url: str, title: str, *, xhs_note=None) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        item = db.get(LibraryItem, item_id)
        if job is None or item is None:
            return

        if xhs_note is not None:
            _record_xhs_identity(db, item, xhs_note)
        media = published["media"]
        _upsert_asset(db, item_id, "video", published["video"], media)
        if published.get("poster"):
            asset = _upsert_asset(db, item_id, "poster", published["poster"], {})
            item.cover_asset_id = asset.id

        item.duration_seconds = media.get("duration") or item.duration_seconds
        item.archive_status = "ready"
        item.source_status = "accessible"
        item.updated_at = utcnow()

        job.status = "ready"
        job.stage = "ready"
        job.error_code = ""
        job.error_message = ""
        job.finished_at = utcnow()
        job.lease_owner = None
        job.lease_expires_at = None
        db.commit()
    logger.info(f"archive job {job_id} → ready ({title[:40]}, {platform}, {url[:60]})")


def _upsert_asset(db: Session, item_id: str, kind: str, path, media: dict) -> Asset:
    rel_path = storage.relative_to_archive(path)
    asset = db.execute(
        select(Asset).where(Asset.item_id == item_id, Asset.kind == kind)
    ).scalars().first()
    if asset is None:
        asset = Asset(item_id=item_id, kind=kind, rel_path=rel_path)
        db.add(asset)
    asset.rel_path = rel_path
    asset.bytes = path.stat().st_size
    asset.sha256 = archive_service.sha256_of(path)
    asset.media_info = json.dumps(media, ensure_ascii=False)
    asset.status = "ready"
    db.flush()
    return asset


def _finish(
    job_id: str,
    status: str,
    *,
    stage: str,
    code: str = "",
    message: str = "",
    archive_status: str | None = None,
    source_status: str | None = None,
) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        job.status = status
        job.stage = stage
        job.error_code = code
        job.error_message = message
        job.finished_at = utcnow()
        job.lease_owner = None
        job.lease_expires_at = None
        item = db.get(LibraryItem, job.item_id)
        if item is not None:
            if source_status:
                # "deleted" / "violation" / "risk_control" are page states, not
                # extraction failures: the reader has to be able to say so.
                item.source_status = source_status
            target = archive_status
            current = _get_status(item, job.kind)
            if target is None and status == "canceled" and current != "ready":
                target = "canceled"
            if target == "failed" and job.kind == "note":
                # A retry of an old failed job must not mask a note that is
                # already readable; the version list stays the source of truth.
                from app.db.models.library import NoteVersion

                has_note = db.execute(
                    select(NoteVersion.id).where(NoteVersion.item_id == job.item_id).limit(1)
                ).first()
                if has_note:
                    target = "ready"
            if target:
                _set_status(item, job.kind, target)
                item.updated_at = utcnow()
        db.commit()


def execute_job(job_id: str) -> None:
    """Route a claimed job to the handler for its kind."""
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        kind = job.kind
        logger.info("job %s started item=%s kind=%s attempt=%s/%s",
                    job_id, job.item_id, kind, job.attempts, job.max_attempts)
    stopped = threading.Event()
    def heartbeat():
        while not stopped.wait(min(30, max(1, LEASE_SECONDS / 3))):
            with SessionLocal() as db:
                current = db.get(Job, job_id)
                if current is None or current.status != "running" or current.lease_owner != OWNER:
                    return
                current.lease_expires_at = utcnow() + timedelta(seconds=LEASE_SECONDS)
                db.commit()
    threading.Thread(target=heartbeat, daemon=True).start()
    try:
        with reporting(_progress_sink(job_id)):
            if kind == "transcript":
                _execute_transcript(job_id)
            elif kind == "note":
                _execute_note(job_id)
            else:
                execute_archive(job_id)
    finally:
        stopped.set()


def _execute_transcript(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        item = db.get(LibraryItem, job.item_id)
        if item is None:
            _finish(job_id, "failed", stage="failed", code="item_missing",
                    message="收藏已被删除")
            return
        source = db.execute(
            select(ItemSource).where(ItemSource.item_id == item.id).order_by(ItemSource.is_primary.desc())
        ).scalars().first()
        platform = source.platform if source else ""
        url = (source.source_url if source else item.canonical_url) or item.canonical_url
        item_id = item.id
        num_speakers = json.loads(job.payload or "{}").get("num_speakers")
        cancel = bool(job.cancel_requested)

    if cancel:
        _finish(job_id, "canceled", stage="canceled")
        return

    try:
        scratch = storage.work_dir(job_id)
        if platform != xiaohongshu.PLATFORM:
            _refresh_metadata(job_id, item_id, platform, url, scratch)
        elif item.kind != "video":
            raise transcript_service.TranscriptError("xhs_not_video", "这篇小红书笔记是图文，可直接生成笔记")
        _set_stage(job_id, "checking_subtitles", "running")
        options = {"num_speakers": num_speakers} if num_speakers is not None else {}
        payload = transcript_service.transcribe(item, platform, url, **options)
        if _cancelled(job_id):
            _finish(job_id, "canceled", stage="canceled")
            return
        subtitle_path = None
        if payload.get("timestamps_trusted"):
            subtitle_path = transcript_service.write_vtt(item_id, payload.get("segments") or [])

        with SessionLocal() as db:
            transcript_service.persist(db, item_id, payload)
            if subtitle_path is not None:
                _upsert_asset(db, item_id, "subtitle", subtitle_path, {})
            job = db.get(Job, job_id)
            item = db.get(LibraryItem, item_id)
            if job is None or item is None:
                return
            item.transcript_status = "ready"
            item.updated_at = utcnow()
            job.status = "ready"
            job.stage = "ready"
            job.error_code = ""
            job.error_message = ""
            job.finished_at = utcnow()
            job.lease_owner = None
            job.lease_expires_at = None
            db.commit()
        logger.info(f"transcript job {job_id} → ready ({payload.get('source')}, {len(payload.get('segments') or [])} 段)")
    except transcript_service.TranscriptError as exc:
        logger.warning(f"transcript job {job_id} failed: {exc.code} {exc.message}")
        _finish(job_id, "failed", stage="failed", code=exc.code, message=exc.message,
                archive_status="failed")
    except Exception as exc:  # noqa: BLE001
        logger.error(f"transcript job {job_id} crashed: {exc}\n{traceback.format_exc()}")
        _finish(job_id, "failed", stage="failed", code="internal_error",
                message="转写过程出现未预期错误", archive_status="failed")
    finally:
        storage.remove_work_dir(job_id)


def _execute_note(job_id: str) -> None:
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        if job is None:
            return
        item_id = job.item_id
        payload = json.loads(job.payload or "{}")
        cancel = bool(job.cancel_requested)

    if cancel:
        _finish(job_id, "canceled", stage="canceled")
        return

    try:
        _set_stage(job_id, "summarizing", "running")
        with SessionLocal() as db:
            note = note_service.generate(
                db, item_id,
                style=payload.get("style") or "",
                provider_id=payload.get("provider_id") or None,
                model_name=payload.get("model_name") or None,
            )
            if _cancelled(job_id):
                _finish(job_id, "canceled", stage="canceled")
                return
            note_service.persist(db, item_id, note)
            job = db.get(Job, job_id)
            item = db.get(LibraryItem, item_id)
            if job is None or item is None:
                return
            item.note_status = "ready"
            item.updated_at = utcnow()
            job.status = "ready"
            job.stage = "ready"
            job.error_code = ""
            job.error_message = ""
            job.finished_at = utcnow()
            job.lease_owner = None
            job.lease_expires_at = None
            db.commit()
        logger.info(f"note job {job_id} → ready ({note.get('model_name')})")
    except note_service.NoteError as exc:
        logger.warning(f"note job {job_id} failed: {exc.code} {exc.message}")
        _finish(job_id, "failed", stage="failed", code=exc.code, message=exc.message,
                archive_status="failed")
    except Exception as exc:  # noqa: BLE001
        logger.error(f"note job {job_id} crashed: {exc}\n{traceback.format_exc()}")
        _finish(job_id, "failed", stage="failed", code="internal_error",
                message="生成笔记时出现未预期错误", archive_status="failed")


def reconcile_statuses() -> int:
    """Repair item statuses left mid-flight by a crash or kill.

    A status of queued/running with no matching active job is stale: the row is
    reset to what actually exists on disk/db instead of spinning forever.
    """
    from app.db.models.library import Asset, NoteVersion, Transcript

    fixed = 0
    with SessionLocal() as db:
        for item in db.execute(select(LibraryItem)).scalars().all():
            for kind, field in STATUS_FIELDS.items():
                value = getattr(item, field)
                if value not in ("queued", "running", "verifying"):
                    continue
                active = db.execute(
                    select(Job.id).where(
                        Job.item_id == item.id, Job.kind == kind, Job.status.in_(ACTIVE_STATUSES)
                    ).limit(1)
                ).first()
                if active:
                    continue
                if kind == "archive":
                    ready = db.execute(
                        select(Asset.id).where(
                            Asset.item_id == item.id, Asset.kind.in_(("video", "article")), Asset.status == "ready"
                        ).limit(1)
                    ).first()
                elif kind == "transcript":
                    ready = db.get(Transcript, item.id)
                else:
                    ready = db.execute(
                        select(NoteVersion.id).where(NoteVersion.item_id == item.id).limit(1)
                    ).first()
                setattr(item, field, "ready" if ready else "none")
                fixed += 1
        db.commit()
    return fixed


async def worker_loop(stop: asyncio.Event) -> None:
    """Claim and run jobs until ``stop`` is set."""
    storage.purge_work_root()
    repaired = reconcile_statuses()
    if repaired:
        logger.info(f"reconciled {repaired} stale item status(es) on startup")
    limit = storage.archive_concurrency()
    running: set[asyncio.Task] = set()

    while not stop.is_set():
        running = {task for task in running if not task.done()}
        if len(running) >= limit:
            await asyncio.sleep(POLL_SECONDS)
            continue

        claimed = None
        try:
            with SessionLocal() as db:
                job = _claim(db)
                if job is not None:
                    claimed = job.id
                # Dependency failures/cancellations are state changes too,
                # even when there is no runnable job in this iteration.
                db.commit()
        except Exception as exc:  # noqa: BLE001
            logger.error(f"job claim failed: {exc}")
            await asyncio.sleep(POLL_SECONDS)
            continue

        if claimed is None:
            await asyncio.sleep(POLL_SECONDS)
            continue

        task = asyncio.create_task(asyncio.to_thread(execute_job, claimed))
        running.add(task)

    # Cancelling asyncio.to_thread does not stop its Python thread. Drain the
    # current jobs before exiting so a restarted server cannot overlap them.
    if running:
        await asyncio.gather(*running, return_exceptions=True)
