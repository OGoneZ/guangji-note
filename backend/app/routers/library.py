"""HTTP surface for the content library.

Success responses use the project envelope (``code: 0``). Failures carry the
HTTP status plus a stable machine code so clients can react without parsing
prose.
"""

import io
import hashlib
from datetime import datetime
import mimetypes
import shutil
from pathlib import Path
import os
import tempfile
import zipfile
from collections.abc import Iterator
from typing import Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.db.engine import get_db
from app.db.models.library import Asset
from app.services import (
    article_service,
    job_service,
    library_service as lib,
    note_service,
    storage,
    transcript_service,
)
from app.utils.logger import get_logger
from app.utils.response import ResponseWrapper as R

logger = get_logger(__name__)
router = APIRouter()


def failure(err: lib.LibraryError) -> JSONResponse:
    return JSONResponse(
        status_code=err.status,
        content={"code": err.code, "msg": err.message, "data": None},
    )


class CreateItemRequest(BaseModel):
    url: str = Field(min_length=1, max_length=4000)
    title: str = Field(default="", max_length=500)
    author: str = Field(default="", max_length=200)
    collection_ids: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    # Optional follow-up work requested at collection time. Both are independent
    # of whether the item itself was created.
    archive: bool = False
    note: bool = False
    style: str = Field(default="", max_length=120)
    quality: str = Field(default="", max_length=32)
    provider_id: str | None = None
    model_name: str | None = None

    def max_height(self) -> int | None:
        # "original" means "no cap": use a very high bound instead of 0, which
        # would otherwise fall back to the default 1080p limit.
        return {"720p": 720, "1080p": 1080, "original": 100000}.get(self.quality)


class BulkRequest(BaseModel):
    item_ids: list[str] = Field(min_length=1, max_length=200)
    action: str
    collection_id: str = ""


class AnnotationRequest(BaseModel):
    block_id: str = Field(min_length=1, max_length=32)
    quote: str = Field(default="", max_length=2000)
    note: str = Field(default="", max_length=2000)
    char_start: int = Field(default=0, ge=0)
    char_end: int = Field(default=0, ge=0)
    context_before: str = Field(default="", max_length=400)
    context_after: str = Field(default="", max_length=400)


class UpdateItemRequest(BaseModel):
    title: str | None = None
    author: str | None = None
    starred: bool | None = None
    later: bool | None = None
    trashed: bool | None = None
    tags: list[str] | None = None
    collection_ids: list[str] | None = None
    expected_revision: int | None = None


class ProgressRequest(BaseModel):
    position_seconds: float | None = Field(default=None, ge=0)
    anchor: dict[str, Any] | None = None
    # Clients send the moment the event happened; the newest event wins.
    event_time: datetime | None = None


class PersonalNoteRequest(BaseModel):
    content: str = Field(default="", max_length=200_000)


class CollectionRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class NoteRequest(BaseModel):
    style: str = Field(default="", max_length=120)
    provider_id: str | None = None
    model_name: str | None = None


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    provider_id: str | None = None
    model_name: str | None = None


@router.get("/library/items")
def list_items(
    db: Session = Depends(get_db),
    q: str = Query(default="", max_length=200),
    kind: Literal["", "video", "article", "link"] = "",
    platform: str = "",
    collection_id: str = "",
    tag: str = "",
    archive_status: str = "",
    note_status: str = "",
    starred: bool | None = None,
    later: bool | None = None,
    in_progress: bool = False,
    trashed: bool = False,
    sort: Literal["new", "old"] = "new",
    cursor: str = "",
    limit: int = 30,
):
    try:
        data = lib.list_items(
            db,
            q=q, kind=kind, platform=platform, collection_id=collection_id, tag=tag,
            archive_status=archive_status, note_status=note_status,
            starred=starred, later=later, in_progress=in_progress, trashed=trashed, sort=sort,
            cursor=cursor, limit=limit,
        )
    except lib.LibraryError as err:
        return failure(err)
    return R.success(data=data)


@router.post("/library/items/preview")
def preview_item(body: CreateItemRequest, db: Session = Depends(get_db)):
    try:
        return R.success(data=lib.preview_item(db, body.url))
    except lib.LibraryError as err:
        return failure(err)
    except ValueError as err:
        return failure(lib.LibraryError("invalid_link", str(err)))


@router.post("/library/items")
def create_item(body: CreateItemRequest, db: Session = Depends(get_db)):
    try:
        item, created = lib.create_item(
            db,
            url=body.url,
            title=body.title,
            author=body.author,
            collection_ids=body.collection_ids,
            tags=body.tags,
        )
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    except ValueError as exc:  # ingestion rejects unusable input
        db.rollback()
        return JSONResponse(status_code=400, content={"code": "invalid_link", "msg": str(exc), "data": None})
    except Exception:
        db.rollback()
        logger.exception("create_item failed")
        return JSONResponse(status_code=500, content={"code": "internal_error", "msg": "收藏失败，请稍后再试", "data": None})
    # Queue follow-up work only after the item exists. A failure here surfaces
    # as a failed job, never as a lost collection.
    jobs = []
    warnings = []
    can_process = item["kind"] != "link" or item["platform"] == "xiaohongshu"
    steps = [
        ("保存本地副本", body.archive and can_process and item["archive_status"] != "ready",
         job_service.enqueue_archive, {"max_height": body.max_height()}),
        ("生成笔记", body.note and can_process and item["note_status"] != "ready",
         job_service.enqueue_note,
         {"style": body.style, "provider_id": body.provider_id, "model_name": body.model_name}),
    ]
    for label, requested, enqueue, payload in steps:
        if not requested:
            continue
        try:
            job, _ = enqueue(db, item["id"], payload)
            result = job_service.job_dto(job)
            db.commit()
            jobs.append(result)
        except Exception:  # noqa: BLE001
            db.rollback()
            warnings.append(f"{label}未能排队，可在详情页重试")
            logger.exception("enqueue follow-up job failed: %s", label)
    return R.success(
        data={"item": item, "created": created, "jobs": jobs, "warnings": warnings},
        msg="已加入收藏库" if created else "这条内容已在收藏库",
    )


@router.get("/library/items/{item_id}")
def item_detail(item_id: str, db: Session = Depends(get_db)):
    try:
        return R.success(data=lib.get_item_detail(db, item_id))
    except lib.LibraryError as err:
        return failure(err)


@router.patch("/library/items/{item_id}")
def update_item(item_id: str, body: UpdateItemRequest, db: Session = Depends(get_db)):
    patch = body.model_dump(exclude_unset=True)
    expected = patch.pop("expected_revision", None)
    try:
        data = lib.update_item(db, item_id, patch, expected_revision=expected)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data)


@router.post("/library/items/{item_id}/trash")
def trash_item(item_id: str, db: Session = Depends(get_db)):
    try:
        data = lib.update_item(db, item_id, {"trashed": True})
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg="已移入回收站")


@router.post("/library/items/{item_id}/restore")
def restore_item(item_id: str, db: Session = Depends(get_db)):
    try:
        data = lib.update_item(db, item_id, {"trashed": False})
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg="已恢复")


@router.put("/library/items/{item_id}/progress")
def save_progress(item_id: str, body: ProgressRequest, db: Session = Depends(get_db)):
    try:
        data = lib.save_progress(
            db, item_id,
            position_seconds=body.position_seconds,
            anchor=body.anchor,
            event_time=body.event_time,
        )
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data)


@router.put("/library/items/{item_id}/note")
def save_personal_note(item_id: str, body: PersonalNoteRequest, db: Session = Depends(get_db)):
    try:
        data = lib.save_personal_note(db, item_id, body.content)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data)


@router.get("/library/facets")
def library_facets(db: Session = Depends(get_db)):
    return R.success(data=lib.facets(db))


@router.get("/library/collections")
def get_collections(db: Session = Depends(get_db)):
    return R.success(data=lib.list_collections(db))


@router.post("/library/collections")
def post_collection(body: CollectionRequest, db: Session = Depends(get_db)):
    try:
        data = lib.create_collection(db, body.name)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg="收藏夹已创建")


@router.patch("/library/collections/{collection_id}")
def patch_collection(collection_id: str, body: CollectionRequest, db: Session = Depends(get_db)):
    try:
        data = lib.rename_collection(db, collection_id, body.name)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data)


@router.delete("/library/collections/{collection_id}")
def remove_collection(collection_id: str, db: Session = Depends(get_db)):
    try:
        lib.delete_collection(db, collection_id)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(msg="收藏夹已删除，内容仍在收藏库中")


# --------------------------------------------------------------------------
# archive jobs
# --------------------------------------------------------------------------

@router.post("/library/items/{item_id}/archive")
def archive_item(item_id: str, db: Session = Depends(get_db)):
    try:
        job, created = job_service.enqueue_archive(db, item_id)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    except ValueError:
        db.rollback()
        return JSONResponse(status_code=404, content={"code": "item_not_found", "msg": "收藏不存在", "data": None})
    return R.success(
        data={"job": job_service.job_dto(job), "created": created},
        msg="已加入归档队列" if created else "归档任务已在进行中",
    )


@router.get("/library/jobs")
def get_jobs(item_id: str = "", limit: int = 50, current: bool = False, db: Session = Depends(get_db)):
    jobs = job_service.list_jobs(db, item_id=item_id, limit=limit, current=current)
    return R.success(data=[job_service.job_dto(job) for job in jobs])


@router.get("/library/queue")
def queue(
    tab: Literal["active", "attention", "history"] = "active",
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=25, ge=1, le=100),
    db: Session = Depends(get_db),
):
    return R.success(data=job_service.queue_view(db, tab, offset, limit))


@router.post("/library/jobs/{job_id}/cancel")
def cancel_job(job_id: str, db: Session = Depends(get_db)):
    try:
        job = job_service.request_cancel(db, job_id)
        db.commit()
    except ValueError as err:
        db.rollback()
        return JSONResponse(status_code=409, content={"code": str(err), "msg": "任务当前不可取消", "data": None})
    return R.success(data=job_service.job_dto(job), msg="已请求取消")


@router.post("/library/jobs/{job_id}/retry")
def retry_job(job_id: str, db: Session = Depends(get_db)):
    try:
        job = job_service.retry_job(db, job_id)
        db.commit()
    except ValueError as err:
        db.rollback()
        message = "重试次数已用尽" if str(err) == "attempts_exhausted" else "这个任务当前不能重试"
        return JSONResponse(status_code=409, content={"code": str(err), "msg": message, "data": None})
    return R.success(data=job_service.job_dto(job), msg="已重新排队")


# --------------------------------------------------------------------------
# media access
# --------------------------------------------------------------------------

MIME_TYPES = {
    "video": "video/mp4",
    "poster": "image/jpeg",
    "subtitle": "text/vtt",
    "transcript": "application/json",
    "note": "text/markdown",
    "snapshot": "text/html",
}
CHUNK_SIZE = 256 * 1024


def _range_iterator(path, start: int, end: int) -> Iterator[bytes]:
    with path.open("rb") as handle:
        handle.seek(start)
        remaining = end - start + 1
        while remaining > 0:
            chunk = handle.read(min(CHUNK_SIZE, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def _parse_range(header: str, size: int) -> tuple[int, int] | None:
    """Return an inclusive (start, end) or None when the header is unsatisfiable."""
    if not header.startswith("bytes="):
        return None
    spec = header[len("bytes="):].split(",")[0].strip()
    if "-" not in spec:
        return None
    raw_start, raw_end = spec.split("-", 1)
    try:
        if raw_start == "":
            length = int(raw_end)
            if length <= 0:
                return None
            start = max(0, size - length)
            end = size - 1
        else:
            start = int(raw_start)
            end = int(raw_end) if raw_end else size - 1
    except ValueError:
        return None
    if start > end or start >= size:
        return None
    return start, min(end, size - 1)


@router.api_route("/library/assets/{asset_id}", methods=["GET", "HEAD"])
def get_asset(asset_id: str, request: Request, db: Session = Depends(get_db)):
    asset = db.get(Asset, asset_id)
    if asset is None:
        return JSONResponse(status_code=404, content={"code": "asset_not_found", "msg": "文件不存在", "data": None})

    try:
        path = storage.resolve_asset(asset.rel_path)
    except ValueError:
        return JSONResponse(status_code=400, content={"code": "asset_path_invalid", "msg": "文件路径异常", "data": None})

    if not path.is_file():
        return JSONResponse(status_code=404, content={"code": "asset_missing", "msg": "本地文件缺失", "data": None})

    size = path.stat().st_size
    media_type = MIME_TYPES.get(asset.kind, "application/octet-stream")
    headers = {"accept-ranges": "bytes", "content-type": media_type}

    range_header = request.headers.get("range")
    if range_header:
        parsed = _parse_range(range_header, size)
        if parsed is None:
            return JSONResponse(
                status_code=416,
                headers={"content-range": f"bytes */{size}"},
                content={"code": "range_not_satisfiable", "msg": "请求范围无效", "data": None},
            )
        start, end = parsed
        headers["content-range"] = f"bytes {start}-{end}/{size}"
        headers["content-length"] = str(end - start + 1)
        if request.method == "HEAD":
            return StreamingResponse(iter(()), status_code=206, headers=headers)
        return StreamingResponse(_range_iterator(path, start, end), status_code=206, headers=headers)

    headers["content-length"] = str(size)
    if request.method == "HEAD":
        return StreamingResponse(iter(()), status_code=200, headers=headers)
    return StreamingResponse(_range_iterator(path, 0, size - 1), status_code=200, headers=headers)


@router.get("/library/items/{item_id}/assets")
def item_assets(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    rows = db.execute(select(Asset).where(Asset.item_id == item_id)).scalars()
    return R.success(data=[
        {
            "id": row.id,
            "kind": row.kind,
            "bytes": row.bytes,
            "sha256": row.sha256,
            "status": row.status,
            "url": f"/api/library/assets/{row.id}",
        }
        for row in rows
    ])


@router.get("/library/items/{item_id}/article")
def get_article(item_id: str, db: Session = Depends(get_db)):
    try:
        item = lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    article = article_service.load_article(item_id)
    if article is None:
        return JSONResponse(
            status_code=404,
            content={"code": "article_not_archived", "msg": "这篇文章还没有可离线阅读的正文", "data": None},
        )
    return R.success(data={**article, "archive_status": item.archive_status})


@router.get("/library/items/{item_id}/resources/{filename}")
def get_article_resource(item_id: str, filename: str):
    try:
        path = article_service.resolve_resource(item_id, filename)
    except ValueError:
        return JSONResponse(status_code=400, content={"code": "resource_invalid", "msg": "资源路径异常", "data": None})
    if not path.is_file():
        return JSONResponse(status_code=404, content={"code": "resource_missing", "msg": "资源文件缺失", "data": None})
    media_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return FileResponse(
        path,
        media_type=media_type,
        headers={"cache-control": "private, max-age=31536000, immutable"},
    )


@router.get("/library/storage")
def storage_info(db: Session = Depends(get_db)):
    try:
        usage = storage.disk_usage()
    except OSError as exc:
        return JSONResponse(status_code=503, content={"code": "storage_unavailable", "msg": f"归档目录不可用：{exc}", "data": None})
    archived = db.execute(
        select(Asset).where(Asset.kind.in_(("video", "article")))
    ).scalars().all()
    return R.success(
        data={
            **usage,
            "archived_files": len(archived),
            "archived_bytes": sum(row.bytes for row in archived),
            "max_height": storage.archive_max_height(),
        }
    )


# --------------------------------------------------------------------------
# transcript, notes and grounded Q&A
# --------------------------------------------------------------------------

@router.post("/library/items/{item_id}/transcript")
def start_transcript(
    item_id: str, num_speakers: int | None = Query(default=None, ge=1, le=12),
    db: Session = Depends(get_db),
):
    try:
        job, created = job_service.enqueue_transcript(db, item_id, num_speakers=num_speakers)
        db.commit()
    except ValueError:
        db.rollback()
        return JSONResponse(status_code=404, content={"code": "item_not_found", "msg": "收藏不存在", "data": None})
    return R.success(
        data={"job": job_service.job_dto(job), "created": created},
        msg="已加入转写队列" if created else "转写任务已在进行中",
    )


@router.get("/library/items/{item_id}/transcript")
def get_transcript(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    data = transcript_service.load(db, item_id)
    if data is None:
        return JSONResponse(status_code=404, content={"code": "transcript_missing", "msg": "还没有转写文本", "data": None})
    return R.success(data=data)


class SpeakerNameRequest(BaseModel):
    name: str = Field(max_length=40)
    revision: str = Field(max_length=40)


@router.patch("/library/items/{item_id}/transcript/speakers/{speaker}")
def rename_speaker(item_id: str, speaker: str, body: SpeakerNameRequest, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    name = body.name.strip()
    if name and not name.isprintable():
        return JSONResponse(status_code=422, content={"code": "invalid_speaker_name", "msg": "请输入单行名称"})
    if not transcript_service.rename_speaker(db, item_id, speaker, name, body.revision):
        db.rollback()
        return JSONResponse(status_code=409, content={"code": "speaker_conflict", "msg": "逐字稿已变化，请刷新后再试"})
    db.commit()
    return R.success(data=transcript_service.load(db, item_id))


@router.post("/library/items/{item_id}/notes")
def start_note(item_id: str, body: NoteRequest, db: Session = Depends(get_db)):
    try:
        job, created = job_service.enqueue_note(
            db, item_id,
            {"style": body.style, "provider_id": body.provider_id, "model_name": body.model_name},
        )
        db.commit()
    except ValueError:
        db.rollback()
        return JSONResponse(status_code=404, content={"code": "item_not_found", "msg": "收藏不存在", "data": None})
    return R.success(
        data={"job": job_service.job_dto(job), "created": created},
        msg="已加入笔记队列" if created else "笔记任务已在进行中",
    )


@router.get("/library/items/{item_id}/notes")
def list_notes(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    return R.success(data=note_service.list_notes(db, item_id))


@router.put("/library/items/{item_id}/notes/{version_id}/default")
def set_default_note(item_id: str, version_id: str, db: Session = Depends(get_db)):
    try:
        item = lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    version = db.get(lib.NoteVersion, version_id)
    if version is None or version.item_id != item_id:
        return JSONResponse(status_code=404, content={"code": "note_not_found", "msg": "笔记版本不存在", "data": None})
    item.default_note_version_id = version.id
    db.commit()
    return R.success(data=note_service.list_notes(db, item_id))


@router.get("/library/items/{item_id}/notes/{version_id}")
def get_note(item_id: str, version_id: str, db: Session = Depends(get_db)):
    try:
        return R.success(data=note_service.get_note(db, item_id, version_id))
    except note_service.NoteError as err:
        return JSONResponse(status_code=404, content={"code": err.code, "msg": err.message, "data": None})


@router.post("/library/items/{item_id}/ask")
def ask(item_id: str, body: AskRequest, db: Session = Depends(get_db)):
    try:
        data = note_service.ask(
            db, item_id, body.question,
            provider_id=body.provider_id, model_name=body.model_name,
        )
        db.commit()
    except note_service.NoteError as err:
        db.rollback()
        status = 409 if err.code == "transcript_required" else 400
        return JSONResponse(status_code=status, content={"code": err.code, "msg": err.message, "data": None})
    return R.success(data=data)


@router.get("/library/items/{item_id}/ask")
def list_ask(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    return R.success(data=note_service.list_ask_turns(db, item_id))


@router.delete("/library/items/{item_id}/ask")
def clear_ask(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
        data = note_service.clear_ask_turns(db, item_id)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg="问答记录已清空")


# --------------------------------------------------------------------------
# chapters, highlights and bulk organisation
# --------------------------------------------------------------------------

@router.get("/library/items/{item_id}/chapters")
def get_chapters(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    return R.success(data=note_service.chapters(db, item_id))


@router.get("/library/items/{item_id}/annotations")
def list_annotations(item_id: str, db: Session = Depends(get_db)):
    try:
        lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)
    return R.success(data=lib.list_annotations(db, item_id))


@router.post("/library/items/{item_id}/annotations")
def create_annotation(item_id: str, body: AnnotationRequest, db: Session = Depends(get_db)):
    try:
        data = lib.add_annotation(
            db, item_id,
            block_id=body.block_id, quote=body.quote, note=body.note,
            char_start=body.char_start, char_end=body.char_end,
            context_before=body.context_before, context_after=body.context_after,
        )
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg="已标记为重点")


@router.delete("/library/items/{item_id}/annotations/{annotation_id}")
def remove_annotation(item_id: str, annotation_id: str, db: Session = Depends(get_db)):
    try:
        lib.delete_annotation(db, item_id, annotation_id)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(msg="已取消标记")


@router.post("/library/items/bulk")
def bulk(body: BulkRequest, db: Session = Depends(get_db)):
    try:
        data = lib.bulk_update(db, body.item_ids, body.action, body.collection_id)
        db.commit()
    except lib.LibraryError as err:
        db.rollback()
        return failure(err)
    return R.success(data=data, msg=f"已更新 {data.get('updated', 0)} 条收藏")


# --------------------------------------------------------------------------
# export
# --------------------------------------------------------------------------

EXPORT_KINDS = {
    "note": ("note", "笔记.md", "text/markdown; charset=utf-8"),
    "transcript": ("transcript", "逐字稿.txt", "text/plain; charset=utf-8"),
    "subtitles": ("subtitles", "字幕.vtt", "text/vtt; charset=utf-8"),
}


def _export_body(db: Session, item_id: str, kind: str) -> str:
    if kind == "note":
        note = note_service.latest_note(db, item_id)
        if not note:
            raise FileNotFoundError("还没有笔记版本")
        # The note endpoint already proved the item exists, but reading it again
        # must not crash the export if it was trashed in between.
        item = db.get(lib.LibraryItem, item_id)
        title = item.title if item is not None else ""
        return f"# {title}\n\n{note['content']}"
    if kind == "transcript":
        data = transcript_service.load(db, item_id)
        if not data:
            raise FileNotFoundError("还没有逐字稿")
        stamp = lambda seconds: f"[{int(seconds // 60):02d}:{int(seconds % 60):02d}]"  # noqa: E731
        return "\n".join(f"{stamp(seg['start'])} {seg['text']}" for seg in data["segments"])
    if kind == "subtitles":
        path = storage.item_dir(item_id) / "subtitles" / "subtitles.vtt"
        if not path.is_file():
            raise FileNotFoundError("还没有字幕文件")
        return path.read_text(encoding="utf-8")
    raise ValueError(kind)


@router.get("/library/items/{item_id}/export/{kind}")
def export_text(item_id: str, kind: str, db: Session = Depends(get_db)):
    if kind not in EXPORT_KINDS:
        return JSONResponse(status_code=400, content={"code": "export_unsupported", "msg": "不支持的导出类型", "data": None})
    try:
        lib.get_item(db, item_id)
        body = _export_body(db, item_id, kind)
    except lib.LibraryError as err:
        return failure(err)
    except FileNotFoundError as exc:
        return JSONResponse(status_code=404, content={"code": "export_not_ready", "msg": str(exc), "data": None})

    entry, filename, media_type = EXPORT_KINDS[kind]
    # RFC 5987: the header must stay ASCII, so percent-encode the UTF-8 name.
    headers = {"content-disposition": f"attachment; filename*=UTF-8''{quote(filename)}"}
    return StreamingResponse(iter([body.encode("utf-8")]), media_type=media_type, headers=headers)


@router.get("/library/items/{item_id}/export-package.zip")
def export_package(item_id: str, background: BackgroundTasks, db: Session = Depends(get_db)):
    """Everything that exists for this item, zipped.

    Only files that are actually present are added; the archive never gains a
    fake entry just because the UI has a button for it.
    """
    try:
        item = lib.get_item(db, item_id)
    except lib.LibraryError as err:
        return failure(err)

    folder = storage.item_dir(item_id)
    if not folder.is_dir():
        return JSONResponse(status_code=404, content={"code": "export_not_ready", "msg": "本地还没有这份内容的归档", "data": None})

    handle, temp_path = tempfile.mkstemp(prefix="guangji-export-", suffix=".zip")
    os.close(handle)
    try:
        with zipfile.ZipFile(temp_path, "w", zipfile.ZIP_DEFLATED) as bundle:
            for root, _dirs, files in os.walk(folder):
                for name in files:
                    full = os.path.join(root, name)
                    bundle.write(full, os.path.relpath(full, folder))
            notes = note_service.list_notes(db, item_id)
            if notes:
                latest = note_service.get_note(db, item_id, notes[0]["id"])
                bundle.writestr("笔记.md", f"# {item.title}\n\n{latest['content']}")
            personal = db.get(lib.PersonalNote, item_id)
            if personal and personal.content.strip():
                bundle.writestr("自己的想法.md", personal.content)
    except Exception:  # noqa: BLE001
        logger.exception("export package failed")
        os.unlink(temp_path)
        return JSONResponse(status_code=500, content={"code": "export_failed", "msg": "打包失败，请稍后再试", "data": None})

    # A cleanup race must not surface as an error after the response is sent.
    def _cleanup() -> None:
        Path(temp_path).unlink(missing_ok=True)

    background.add_task(_cleanup)
    filename = f"{item.title[:40] or item_id}.zip"
    return FileResponse(
        temp_path,
        media_type="application/zip",
        headers={"content-disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
        background=background,
    )


# --------------------------------------------------------------------------
# preferences
# --------------------------------------------------------------------------

class PreferencesRequest(BaseModel):
    archive_on_collect: bool | None = None
    note_on_collect: bool | None = None
    note_style: str | None = None
    note_provider_id: str | None = None
    note_model_name: str | None = None


@router.get("/library/preferences")
def get_preferences(db: Session = Depends(get_db)):
    return R.success(data=lib.read_preferences(db))


@router.patch("/library/preferences")
def patch_preferences(body: PreferencesRequest, db: Session = Depends(get_db)):
    patch = body.model_dump(exclude_unset=True, exclude_none=True)
    data = lib.write_preferences(db, patch)
    db.commit()
    return R.success(data=data)


# --------------------------------------------------------------------------
# trash maintenance
# --------------------------------------------------------------------------

def _trash_snapshot(rows) -> str:
    digest = hashlib.sha256()
    for item in sorted(rows, key=lambda row: row.id):
        digest.update(f"{item.id}:{item.trashed_at.isoformat()}\n".encode())
    return digest.hexdigest()


@router.get("/library/trash/preview")
def trash_preview(db: Session = Depends(get_db)):
    from app.db.models.library import LibraryItem

    rows = db.execute(select(LibraryItem).where(LibraryItem.trashed_at.is_not(None))).scalars().all()
    files = 0
    total_bytes = 0
    for item in rows:
        folder = storage.item_dir(item.id)
        if not folder.is_dir():
            continue
        for root, _dirs, names in os.walk(folder):
            for name in names:
                files += 1
                try:
                    total_bytes += (Path(root) / name).stat().st_size
                except OSError:
                    continue
    return R.success(data={"items": len(rows), "files": files, "bytes": total_bytes, "snapshot": _trash_snapshot(rows)})


@router.post("/library/trash/purge")
def trash_purge(confirm: bool = False, snapshot: str | None = None, db: Session = Depends(get_db)):
    """Permanently remove trashed items and their archive folders.

    Requires an explicit ``confirm`` flag: this is the only destructive action
    in the library and it must never run as a side effect of something else.
    """

    from app.db.models.library import LibraryItem

    if not confirm:
        return JSONResponse(
            status_code=400,
            content={"code": "confirmation_required", "msg": "清空回收站需要显式确认", "data": None},
        )

    # Serialize the confirmed snapshot with restores and newly trashed items.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    rows = db.execute(select(LibraryItem).where(LibraryItem.trashed_at.is_not(None))).scalars().all()
    if snapshot is not None and snapshot != _trash_snapshot(rows):
        db.rollback()
        return failure(lib.LibraryError("trash_changed", "回收站已变化，请重新确认清空范围", 409))
    removed_items = 0
    removed_dirs = 0
    for item in rows:
        folder = storage.item_dir(item.id)
        if folder.is_dir():
            try:
                shutil.rmtree(folder)
            except OSError:
                # A locked or already-removed folder must not block the purge.
                logger.warning("trash purge could not remove %s", folder)
                continue
            removed_dirs += 1
        db.delete(item)
        removed_items += 1
    # Deleting rows only flushes to the transaction; without the commit the
    # session closes and rolls everything back.
    db.commit()
    return R.success(data={"items": removed_items, "folders": removed_dirs, "remaining": len(rows) - removed_items}, msg="回收站已清空")
