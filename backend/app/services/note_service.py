"""Note generation and timestamp-grounded Q&A for library items.

Both reuse the project's existing provider/model configuration and GPT factory.
Notes are versioned instead of overwritten, and Q&A answers carry citations
that the player can seek to — an answer with no real timestamp must not look
like it has one.
"""

from __future__ import annotations

import json
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models.library import LibraryItem, NoteVersion, Transcript, utcnow
from app.gpt.gpt_factory import GPTFactory
from app.models.gpt_model import GPTSource
from app.models.model_config import ModelConfig
from app.models.transcriber_model import TranscriptSegment
from app.services.provider import ProviderService
from app.utils.logger import get_logger

logger = get_logger(__name__)

MAX_CONTEXT_CHARS = 12_000
CITATION = re.compile(r"\[(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\]")


class NoteError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = True):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


# --------------------------------------------------------------------------
# model selection
# --------------------------------------------------------------------------

def _first_model_name(db: Session, provider_id: str) -> str:
    """Pick a model for a provider.

    ``models.provider_id`` is an integer in the schema while provider ids are
    strings, so an exact match can miss. Read the table directly and fall back
    instead of telling the user they have no models when the settings page
    clearly lists some.
    """
    from app.db.models.models import Model

    rows = db.execute(select(Model).order_by(Model.id)).scalars().all()
    if not rows:
        return ""
    wanted = {str(provider_id)}
    try:
        wanted.add(int(provider_id))
    except (TypeError, ValueError):
        pass
    for row in rows:
        if str(row.provider_id) in {str(item) for item in wanted}:
            return row.model_name or ""
    return rows[0].model_name or ""


def resolve_model(
    db: Session,
    provider_id: str | None,
    model_name: str | None,
) -> tuple[ModelConfig, str]:
    """Explicit choice wins; otherwise fall back to the first configured provider."""
    provider = None
    if provider_id:
        provider = ProviderService.get_provider_by_id(provider_id)
        if provider is None:
            raise NoteError("provider_not_found", "选择的模型提供商不存在", retryable=False)
    else:
        from app.db.provider_dao import get_enabled_providers

        for candidate in get_enabled_providers() or []:
            provider = ProviderService.provider_to_dict(candidate)
            if provider:
                break
    if provider is None:
        raise NoteError(
            "provider_not_configured",
            "还没有配置可用的 AI 模型，请先在设置中添加提供商",
            retryable=False,
        )

    chosen = model_name or ""
    if not chosen:
        chosen = _first_model_name(db, provider["id"])
    if not chosen:
        raise NoteError(
            "model_not_configured",
            "这个提供商还没有可用模型，请先在设置中添加模型",
            retryable=False,
        )

    config = ModelConfig(
        api_key=provider["api_key"],
        base_url=provider["base_url"],
        model_name=chosen,
        provider=provider["type"],
        name=provider["name"],
    )
    return config, chosen


# --------------------------------------------------------------------------
# notes
# --------------------------------------------------------------------------

def _segments(db: Session, item_id: str) -> list[TranscriptSegment]:
    record = db.get(Transcript, item_id)
    if record is None or not record.full_text.strip():
        raise NoteError("transcript_required", "需要先完成转写，才能生成笔记", retryable=False)
    try:
        raw = json.loads(record.segments)
    except ValueError:
        raw = []
    segments = [TranscriptSegment(start=float(s.get("start", 0)), end=float(s.get("end", 0)),
                                  text=s.get("text", "")) for s in raw if s.get("text")]
    if not segments:
        segments = [TranscriptSegment(start=0, end=0, text=record.full_text)]
    return segments


def generate(db: Session, item_id: str, *, style: str = "",
             provider_id: str | None = None, model_name: str | None = None) -> dict:
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise NoteError("item_not_found", "收藏不存在", retryable=False)

    segments = _segments(db, item_id)
    config, chosen = resolve_model(db, provider_id, model_name)

    source = GPTSource(
        segment=segments,
        title=item.title or "未命名内容",
        tags=",".join([]),
        screenshot=False,
        link=False,
        style=style or None,
        _format=["summary"],
    )
    try:
        gpt = GPTFactory().from_config(config)
        markdown = gpt.summarize(source)
    except Exception as exc:  # noqa: BLE001 - surface provider errors as job failures
        raise NoteError("note_failed", f"生成笔记失败：{exc}", retryable=True) from exc

    if not (markdown or "").strip():
        raise NoteError("note_empty", "模型返回了空内容", retryable=True)

    return {"markdown": markdown.strip(), "model_name": chosen, "style": style or ""}


def persist(db: Session, item_id: str, payload: dict) -> NoteVersion:
    record = NoteVersion(
        item_id=item_id,
        content=payload["markdown"],
        model_name=payload.get("model_name") or "",
        style=payload.get("style") or "",
        created_at=utcnow(),
    )
    db.add(record)
    db.flush()
    return record


def list_notes(db: Session, item_id: str) -> list[dict]:
    rows = db.execute(
        select(NoteVersion).where(NoteVersion.item_id == item_id).order_by(NoteVersion.created_at.desc())
    ).scalars()
    return [
        {
            "id": row.id,
            "model_name": row.model_name,
            "style": row.style,
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
            "preview": row.content[:160],
        }
        for row in rows
    ]


def get_note(db: Session, item_id: str, version_id: str) -> dict:
    row = db.get(NoteVersion, version_id)
    if row is None or row.item_id != item_id:
        raise NoteError("note_not_found", "笔记版本不存在", retryable=False)
    return {
        "id": row.id,
        "content": row.content,
        "model_name": row.model_name,
        "style": row.style,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


def latest_note(db: Session, item_id: str) -> dict | None:
    row = db.execute(
        select(NoteVersion)
        .where(NoteVersion.item_id == item_id)
        .order_by(NoteVersion.created_at.desc())
    ).scalars().first()
    return None if row is None else {
        "id": row.id, "content": row.content, "model_name": row.model_name,
        "style": row.style,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


# --------------------------------------------------------------------------
# Q&A grounded in the transcript
# --------------------------------------------------------------------------

def _bigrams(text: str) -> set[str]:
    cleaned = re.sub(r"\s+", "", text)
    return {cleaned[i:i + 2] for i in range(max(0, len(cleaned) - 1))} or {cleaned}


def _ranked_context(segments: list[dict], question: str) -> list[dict]:
    """Lexical retrieval is enough for a single transcript and needs no index."""
    wanted = _bigrams(question)
    scored = []
    for segment in segments:
        text = segment.get("text") or ""
        if not text:
            continue
        hits = len(wanted & _bigrams(text))
        scored.append((hits, segment))
    scored.sort(key=lambda pair: pair[0], reverse=True)

    picked: list[tuple[int, dict]] = []
    budget = MAX_CONTEXT_CHARS
    for hits, segment in scored:
        if hits == 0 and picked:
            break
        cost = len(segment.get("text") or "")
        if cost > budget:
            continue
        picked.append((hits, segment))
        budget -= cost
        if budget <= 0:
            break
    if not picked:
        picked = [(0, segment) for segment in segments[:20]]
    return [segment for _hits, segment in sorted(picked, key=lambda pair: pair[1].get("start", 0))]


def _stamp(seconds: float) -> str:
    total = int(max(0, seconds))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    if hours:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def ask(db: Session, item_id: str, question: str, *, history: list[dict] | None = None,
        provider_id: str | None = None, model_name: str | None = None) -> dict:
    question = (question or "").strip()
    if not question:
        raise NoteError("question_empty", "请输入问题", retryable=False)

    record = db.get(Transcript, item_id)
    if record is None:
        raise NoteError("transcript_required", "需要先完成转写，才能基于内容回答", retryable=False)
    try:
        segments = json.loads(record.segments)
    except ValueError:
        segments = []

    context_segments = _ranked_context(segments, question)
    context = "\n".join(
        f"[{_stamp(s.get('start', 0))}] {(s.get('text') or '').strip()}" for s in context_segments
    )
    if not context.strip():
        raise NoteError("transcript_required", "这份内容还没有可用的转写文本", retryable=False)

    config, chosen = resolve_model(db, provider_id, model_name)
    messages = [
        {
            "role": "system",
            "content": (
                "你是内容助手。只根据给出的带时间戳的转写片段回答。"
                "必须用 [mm:ss] 的形式标注引用来源，不要编造片段里没有的信息。"
                "如果片段不足以回答，就直接说明资料不足。"
            ),
        },
        {"role": "user", "content": f"转写片段：\n{context}\n\n问题：{question}"},
    ]
    for message in (history or [])[-6:]:
        if message.get("role") in ("user", "assistant") and message.get("content"):
            messages.insert(1, {"role": message["role"], "content": message["content"][:2000]})

    try:
        gpt = GPTFactory().from_config(config)
        response = gpt.client.chat.completions.create(model=gpt.model, messages=messages)
        answer = (response.choices[0].message.content or "").strip()
    except Exception as exc:  # noqa: BLE001
        raise NoteError("ask_failed", f"问答失败：{exc}", retryable=True) from exc

    citations = []
    seen: set[int] = set()
    for match in CITATION.finditer(answer):
        hours = int(match.group(1))
        minutes = int(match.group(2))
        seconds = int(match.group(3) or 0)
        total = hours * 3600 + minutes * 60 + seconds if match.group(3) else hours * 60 + minutes
        if total in seen:
            continue
        seen.add(total)
        citations.append({"seconds": total, "label": match.group(0).strip("[]")})

    return {
        "answer": answer,
        "model_name": chosen,
        "citations": citations,
        "used_segments": len(context_segments),
        "timestamps_trusted": bool(record.timestamps_trusted),
    }
