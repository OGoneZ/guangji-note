"""Note generation and timestamp-grounded Q&A for library items.

Both reuse the project's existing provider/model configuration and GPT factory.
Notes are versioned instead of overwritten, and Q&A answers carry citations
that the player can seek to — an answer with no real timestamp must not look
like it has one.
"""

from __future__ import annotations

import base64
from io import BytesIO
import json
import re

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models.library import AskTurn, ItemSource, LibraryItem, NoteVersion, Transcript, utcnow
from app.gpt.gpt_factory import GPTFactory
from app.models.gpt_model import GPTSource
from app.models.model_config import ModelConfig
from app.models.transcriber_model import TranscriptSegment
from app.services import article_service, storage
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
    return ""


def resolve_model(
    db: Session,
    provider_id: str | None,
    model_name: str | None,
) -> tuple[ModelConfig, str]:
    """Explicit choice wins, then the saved defaults, then the first provider."""
    from app.services.library_service import read_preferences

    preferences = read_preferences(db)
    explicit_provider = provider_id
    provider_id = provider_id or (preferences.get("note_provider_id") or None)
    if not model_name and (not explicit_provider or explicit_provider == preferences.get("note_provider_id")):
        model_name = preferences.get("note_model_name") or None

    from app.db.models.providers import Provider
    from app.db.models.models import Model

    candidates = db.query(Provider).filter(Provider.enabled == 1).order_by(Provider.name).all()
    provider = None
    chosen = model_name or ""
    for candidate in candidates:
        if provider_id and str(candidate.id) != str(provider_id):
            continue
        if not (candidate.api_key or "").strip():
            continue
        names = [row.model_name for row in db.query(Model).all() if str(row.provider_id) == str(candidate.id)]
        if not names or (chosen and chosen not in names):
            continue
        provider = ProviderService.provider_to_dict(candidate)
        chosen = chosen or names[0]
        break
    if provider is None:
        raise NoteError("model_not_configured", "所选模型服务未启用、缺少密钥或模型不可用，请到设置 → 模型服务检查", retryable=False)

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

def _article_segments(item_id: str) -> list[dict]:
    """Articles have no timeline; use their blocks as the text source."""
    article = article_service.load_article(item_id)
    if not article:
        return []
    blocks = []
    position = 0
    for block in article.get("blocks") or []:
        if block.get("type") == "image":
            continue
        text = (block.get("text") or "").strip()
        if not text:
            continue
        # `start` doubles as the citation number; keep the real block id so a
        # reference maps to the paragraph even when images interleave.
        blocks.append({
            "start": float(position),
            "end": float(position + 1),
            "text": text,
            "block_id": block.get("id") or "",
        })
        position += 1
    return blocks


def context_segments(db: Session, item_id: str) -> tuple[list[dict], bool, str]:
    """(segments, timestamps_trusted, source) — transcript first, article blocks next."""
    record = db.get(Transcript, item_id)
    if record is not None and record.full_text.strip():
        try:
            raw = json.loads(record.segments)
        except ValueError:
            raw = []
        segments = [
            {"start": float(seg.get("start", 0)), "end": float(seg.get("end", 0)),
             "text": seg.get("text", ""), "speaker": seg.get("speaker_name") or seg.get("speaker")}
            for seg in raw if seg.get("text")
        ]
        if not segments:
            segments = [{"start": 0.0, "end": 0.0, "text": record.full_text}]
        return segments, bool(record.timestamps_trusted), record.source or "transcript"

    item = db.get(LibraryItem, item_id)
    if item is not None and item.kind == "article":
        blocks = _article_segments(item_id)
        if blocks:
            return blocks, False, "article-body"
    return [], False, ""


def _segments(db: Session, item_id: str) -> tuple[list[TranscriptSegment], str]:
    """(segments, source) — ``source`` is "article-body" for articles, which
    selects the article prompt branch."""
    segments, _trusted, source = context_segments(db, item_id)
    if not segments:
        raise NoteError("transcript_required", "需要先完成转写，才能生成笔记", retryable=False)
    return [TranscriptSegment(start=s["start"], end=s["end"], text=s["text"], speaker=s.get("speaker")) for s in segments], source


def _xhs_visual_context(item, snapshot):
    if item.kind == "article":
        paths = [
            article_service.resolve_resource(item.id, block["src"].rsplit("/", 1)[-1])
            for block in snapshot.get("blocks", []) if block.get("type") == "image" and block.get("src")
        ]
    else:
        paths = [storage.item_dir(item.id) / "media" / "poster.jpg"]
    if len(paths) > 12:
        paths = [paths[round(index * (len(paths) - 1) / 11)] for index in range(12)]
    images = []
    for path in paths:
        try:
            with Image.open(path) as image:
                image.thumbnail((960, 960))
                buffer = BytesIO()
                image.convert("RGB").save(buffer, format="JPEG", quality=76)
        except (OSError, ValueError):
            continue
        images.append("data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii"))
    return images


def generate(db: Session, item_id: str, *, style: str = "",
             provider_id: str | None = None, model_name: str | None = None) -> dict:
    item = db.get(LibraryItem, item_id)
    if item is None:
        raise NoteError("item_not_found", "收藏不存在", retryable=False)

    is_xhs = db.execute(select(ItemSource.id).where(
        ItemSource.item_id == item_id, ItemSource.platform == "xiaohongshu"
    ).limit(1)).scalar_one_or_none() is not None
    snapshot = (article_service.load_article(item_id) or {}) if item.kind == "article" else {}
    images = []
    if is_xhs:
        raw, _trusted, body_source = context_segments(db, item_id)
        segments = [TranscriptSegment(start=s["start"], end=s["end"], text=s["text"], speaker=s.get("speaker")) for s in raw]
        if item.kind == "article" or not segments:
            images = _xhs_visual_context(item, snapshot)
            body_source = "article-body"
        if item.kind == "video" and not segments and item.body_text.strip():
            segments = [TranscriptSegment(start=0, end=0, text=item.body_text)]
        if not segments and not images:
            raise NoteError("content_required", "本地归档没有可用于分析的文字或图片", retryable=False)
    else:
        segments, body_source = _segments(db, item_id)
    config, chosen = resolve_model(db, provider_id, model_name)

    # An article body has no timeline: sending it through the video template
    # would put "0:00:00 - " in front of every paragraph and ask for time
    # markers that cannot exist.
    article_switches: dict = {}
    if body_source == "article-body":
        article_switches = {
            "content_kind": "article",
            "article_kind": snapshot.get("kind") or "article",
            "heading_source": snapshot.get("heading_source") or "none",
            "site": snapshot.get("account") or snapshot.get("site") or "网页文章",
        }

    source = GPTSource(
        segment=segments,
        title=item.title or "未命名内容",
        tags=",".join([]),
        screenshot=False,
        video_img_urls=images or None,
        extras=(f"以下是视频发布时的说明，仅作补充素材：\n{item.body_text[:4000]}"
                if is_xhs and item.kind == "video" and body_source != "article-body" and item.body_text else None),
        link=False,
        style=style or None,
        _format=["summary"],
        **article_switches,
    )
    try:
        gpt = GPTFactory().from_config(config)
        try:
            markdown = gpt.summarize(source)
        except Exception as exc:
            detail = str(exc).lower()
            vision_error = any(word in detail for word in (
                "image_url", "multimodal", "vision", "image input", "does not support image",
                "不支持图片", "不支持图像",
            ))
            if not images or not vision_error:
                raise
            if not segments:
                raise NoteError("vision_model_required", "请使用支持图片输入的 AI 模型分析这条内容") from exc
            source.video_img_urls = None
            markdown = gpt.summarize(source)
            if markdown and markdown.strip():
                markdown = "> 本次分析基于文字，所选模型未能读取图片。\n\n" + markdown
    except NoteError:
        raise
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
    default_id = db.scalar(select(LibraryItem.default_note_version_id).where(LibraryItem.id == item_id))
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
            "is_default": row.id == default_id,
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


def _dump(value) -> str:
    return json.dumps(value or [], ensure_ascii=False)


def _load(raw: str) -> list:
    try:
        value = json.loads(raw or "[]")
    except ValueError:
        return []
    return value if isinstance(value, list) else []


#: How many past turns are shown and replayed as context.
ASK_HISTORY_TURNS = 40
ASK_HISTORY_CONTEXT = 6


def list_ask_turns(db: Session, item_id: str) -> list[dict]:
    rows = db.execute(
        select(AskTurn)
        .where(AskTurn.item_id == item_id)
        .order_by(AskTurn.created_at.asc(), AskTurn.id.asc())
        .limit(ASK_HISTORY_TURNS)
    ).scalars()
    return [
        {
            "id": row.id,
            "role": row.role,
            "content": row.content,
            "citations": _load(row.citations),
            "anchors": _load(row.anchors),
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        }
        for row in rows
    ]


def clear_ask_turns(db: Session, item_id: str) -> dict:
    db.query(AskTurn).filter(AskTurn.item_id == item_id).delete(synchronize_session=False)
    db.flush()
    return {"item_id": item_id, "cleared": True}


def _append_turn(db: Session, item_id: str, role: str, content: str,
                 citations: list | None = None, anchors: list | None = None) -> AskTurn:
    record = AskTurn(
        item_id=item_id,
        role=role,
        content=content,
        citations=_dump(citations),
        anchors=_dump(anchors),
        created_at=utcnow(),
    )
    db.add(record)
    db.flush()
    return record


def ask(db: Session, item_id: str, question: str, *,
        provider_id: str | None = None, model_name: str | None = None) -> dict:
    question = (question or "").strip()
    if not question:
        raise NoteError("question_empty", "请输入问题", retryable=False)

    segments, timestamps_trusted, source = context_segments(db, item_id)
    if not segments:
        raise NoteError("transcript_required", "需要先完成转写，才能基于内容回答", retryable=False)

    picked = _ranked_context(segments, question)
    is_article = source == "article-body"
    if is_article:
        # Articles have no timeline; cite paragraph numbers instead so the
        # reader can still jump to the source sentence.
        context = "\n".join(
            f"[§{int(s.get('start', 0)) + 1}] {(s.get('text') or '').strip()}" for s in picked
        )
    else:
        context = "\n".join(
            f"[{_stamp(s.get('start', 0))}] "
            f"{'发言者 ' + s['speaker'] + '：' if s.get('speaker') else ''}{s['text'].strip()}"
            for s in picked
        )
    if not context.strip():
        raise NoteError("transcript_required", "这份内容还没有可用的转写文本", retryable=False)

    config, chosen = resolve_model(db, provider_id, model_name)
    citation_rule = (
        "必须用 [§段落号] 的形式标注引用来源"
        if source == "article-body"
        else "必须用 [mm:ss] 的形式标注引用来源"
    )
    messages = [
        {
            "role": "system",
            "content": (
                f"你是内容助手。只根据给出的带标注的片段回答。{citation_rule}，"
                "不要编造片段里没有的信息。如果片段不足以回答，就直接说明资料不足。"
                "回答使用 Markdown（小标题、列表、加粗按需使用），数学公式用 $...$ 或 $$...$$ 的 LaTeX 语法。"
            ),
        },
    ]
    # Stored turns are the conversation; replay them in chronological order so the
    # model never sees a reversed history. The fragments go last, closest to the
    # fresh question.
    for turn in list_ask_turns(db, item_id)[-ASK_HISTORY_CONTEXT:]:
        if turn["role"] in ("user", "assistant") and turn["content"]:
            messages.append({"role": turn["role"], "content": turn["content"][:2000]})
    messages.append({"role": "user", "content": f"转写片段：\n{context}\n\n问题：{question}"})

    try:
        gpt = GPTFactory().from_config(config)
        response = gpt.client.chat.completions.create(model=gpt.model, messages=messages)
        answer = (response.choices[0].message.content or "").strip()
    except Exception as exc:  # noqa: BLE001
        raise NoteError("ask_failed", f"问答失败：{exc}", retryable=True) from exc

    # Only cite points that actually exist in the transcript / media, so a
    # hallucinated [99:00] never becomes a jump that goes nowhere.
    valid_starts = sorted({round(float(s.get("start", 0)), 1) for s in segments})
    duration = None
    item = db.get(LibraryItem, item_id)
    if item is not None:
        duration = item.duration_seconds

    citations = []
    seen: set[int] = set()
    for match in CITATION.finditer(answer):
        hours = int(match.group(1))
        minutes = int(match.group(2))
        seconds = int(match.group(3) or 0)
        total = hours * 3600 + minutes * 60 + seconds if match.group(3) else hours * 60 + minutes
        if total in seen:
            continue
        if duration and total > float(duration):
            continue
        if valid_starts and not any(abs(total - start) <= 5 for start in valid_starts):
            continue
        seen.add(total)
        citations.append({"seconds": total, "label": match.group(0).strip("[]")})

    anchors = []
    if is_article:
        # §N maps back to the Nth cited segment, which carries its real block id.
        by_position = {int(s.get("start", 0)): s.get("block_id") for s in segments if s.get("block_id")}
        for match in re.finditer(r"\[§(\d{1,4})\]", answer):
            index = int(match.group(1)) - 1
            block_id = by_position.get(index)
            if block_id:
                anchors.append({"block_id": block_id, "label": match.group(0).strip("[]")})

    # Persist the pair only after a real answer, so the stored conversation never
    # contains a question the model failed to answer.
    _append_turn(db, item_id, "user", question)
    _append_turn(db, item_id, "assistant", answer,
                 citations if timestamps_trusted else [], anchors)

    return {
        "answer": answer,
        "model_name": chosen,
        # Only a real timeline can be seeked.
        "citations": citations if timestamps_trusted else [],
        "anchors": anchors,
        "used_segments": len(picked),
        "timestamps_trusted": timestamps_trusted,
        "source": source,
    }


# --------------------------------------------------------------------------
# chapters
# --------------------------------------------------------------------------

CHAPTER_SECONDS = 240


def chapters(db: Session, item_id: str) -> list[dict]:
    """Group the transcript into seekable chapters.

    Derived from the real timeline only: without trusted timestamps a chapter
    list would offer jumps that go nowhere, so it stays empty.
    """
    segments, trusted, _source = context_segments(db, item_id)
    if not trusted or not segments:
        return []

    ordered = sorted(segments, key=lambda seg: seg.get("start", 0))
    total = float(ordered[-1].get("end") or ordered[-1].get("start") or 0)
    if total <= 0:
        return []

    buckets: list[dict] = []
    for segment in ordered:
        start = float(segment.get("start") or 0)
        bucket_index = int(start // CHAPTER_SECONDS)
        text = (segment.get("text") or "").strip()
        if not buckets or buckets[-1]["index"] != bucket_index:
            title = text[:40] if text else f"第 {len(buckets) + 1} 段"
            buckets.append({"index": bucket_index, "start": start, "title": title})
    for position, bucket in enumerate(buckets):
        bucket["end"] = buckets[position + 1]["start"] if position + 1 < len(buckets) else total
    return [
        {"start": round(b["start"], 1), "end": round(b["end"], 1), "title": b["title"]}
        for b in buckets
        if b["end"] > b["start"]
    ]
