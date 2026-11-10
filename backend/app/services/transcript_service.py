"""Produce a transcript from platform subtitles or an audio download.

Order matters and mirrors what the user would expect: platform subtitles are
free and already timed, so they win; speech recognition is the fallback and its
timestamps are only marked trustworthy when the engine says so.
"""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from sqlalchemy import update

from app.db.models.library import LibraryItem, Transcript, utcnow
from app.services.constant import SUPPORT_PLATFORM_MAP
from app.services.transcriber_config_manager import TranscriberConfigManager
from app.transcriber.transcriber_provider import get_transcriber
from app.transcriber.remote_asr import RemoteASRTranscriber
from app.utils.logger import get_logger
from app.services import archive_service, storage
from app.services.processing_progress import report

logger = get_logger(__name__)

AUDIO_SAMPLE_RATE = 16000


class TranscriptError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = True):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


def archived_video(item_id: str) -> Path | None:
    path = storage.item_dir(item_id) / "media" / "video.mp4"
    return path if path.is_file() else None


def extract_audio(video: Path, target: Path) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-i", str(video), "-vn", "-ac", "1", "-ar", str(AUDIO_SAMPLE_RATE),
            "-f", "wav", "-y", str(target),
        ],
        capture_output=True,
        timeout=1800,
    )
    if result.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
        raise TranscriptError(
            "audio_extract_failed",
            f"从归档视频提取音轨失败：{result.stderr[-200:]!r}",
            retryable=True,
        )
    return target


def platform_subtitles(platform: str, url: str):
    """Return the platform's own subtitles when available."""
    downloader = SUPPORT_PLATFORM_MAP.get(platform)
    if downloader is None or not url:
        return None
    try:
        subtitle = downloader.download_subtitles(url)
    except Exception as exc:  # noqa: BLE001 - subtitles are best-effort
        logger.info(f"平台字幕不可用（{platform}）：{exc}")
        return None
    if subtitle and subtitle.full_text.strip() and subtitle.segments:
        return subtitle
    return None


def _segments_payload(segments) -> list[dict]:
    payload = []
    for segment in segments or []:
        start = float(getattr(segment, "start", 0) or 0)
        end = float(getattr(segment, "end", start) or start)
        text = (getattr(segment, "text", "") or "").strip()
        if text:
            entry = {"start": start, "end": end, "text": text}
            if speaker := getattr(segment, "speaker", None):
                entry["speaker"] = speaker
            payload.append(entry)
    return payload


def transcribe(item: LibraryItem, platform: str, url: str, *, num_speakers: int | None = None) -> dict:
    """Blocking: subtitles → ASR. Returns the transcript payload to persist."""
    report("checking_subtitles", message="正在检查平台字幕，优先使用现成字幕")
    subtitle = platform_subtitles(platform, url) if num_speakers is None else None
    if subtitle is not None:
        report("saving_transcript", message="已取得平台字幕，正在保存逐字稿")
        segments = _segments_payload(subtitle.segments)
        return {
            "language": subtitle.language or "",
            "source": "platform-subtitles",
            "timestamps_trusted": len(segments) > 1,
            "full_text": subtitle.full_text.strip(),
            "segments": segments,
        }

    if platform == "xiaohongshu":
        video = archived_video(item.id)
        if video is None:
            raise TranscriptError("xhs_archive_required", "请先完成小红书视频归档")
        if archive_service.probe_media(video, allow_silent=True)["audio_codec"] is None:
            return {"language": "", "source": "no-audio", "timestamps_trusted": False,
                    "full_text": "", "segments": []}

    config = TranscriberConfigManager().get_config()
    try:
        with TemporaryDirectory(prefix=f"transcript-{item.id}-", dir=storage.work_root()) as temporary:
            scratch = Path(temporary)
            video = archived_video(item.id)
            report("extracting_audio" if video else "downloading", message="没有可用字幕，正在准备转写音轨")
            audio = (extract_audio(video, scratch / "audio.wav") if video else
                     archive_service.download_audio(platform, url, scratch, item_id=item.id))
            transcriber = get_transcriber(
                transcriber_type=config.get("transcriber_type"),
                model_size=config.get("whisper_model_size"),
                **({"remote_config": TranscriberConfigManager().remote_config()} if config.get("transcriber_type") == "remote-asr" else {}),
            )
            report("transcribing", message="正在进行语音识别")
            if isinstance(transcriber, RemoteASRTranscriber):
                options = {"num_speakers": num_speakers} if num_speakers is not None else {}
                result = transcriber.transcript(
                    str(audio), cache_dir=storage.item_dir(item.id) / "transcript_parts", **options,
                )
            else:
                result = transcriber.transcript(str(audio))
    except TranscriptError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise TranscriptError("transcription_failed", f"语音转写失败：{exc}", retryable=True) from exc

    segments = _segments_payload(result.segments)
    meta = (result.raw or {}).get("_guangji", {}) if isinstance(result.raw, dict) else {}
    return {
        "language": result.language or "",
        "source": meta.get("source") or config.get("transcriber_type") or "asr",
        "timestamps_trusted": bool(meta.get("timestamps_available")) and len(segments) > 1,
        "full_text": (result.full_text or "").strip(),
        "segments": segments,
    }


def _vtt_time(seconds: float) -> str:
    millis = int(round(max(0.0, seconds) * 1000))
    hours, millis = divmod(millis, 3_600_000)
    minutes, millis = divmod(millis, 60_000)
    secs, millis = divmod(millis, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}.{millis:03}"


def write_vtt(item_id: str, segments: list[dict]) -> Path | None:
    """Browser-playable subtitle track; skipped when there is no timeline."""
    usable = [s for s in segments if (s.get("text") or "").strip()]
    if not usable:
        return None
    folder = storage.item_dir(item_id) / "subtitles"
    folder.mkdir(parents=True, exist_ok=True)
    lines = ["WEBVTT", ""]
    for segment in usable:
        lines.append(f"{_vtt_time(segment.get('start', 0))} --> {_vtt_time(segment.get('end', 0))}")
        lines.append((segment.get("text") or "").strip().replace("\n", " "))
        lines.append("")
    target = folder / "subtitles.vtt"
    target.write_text("\n".join(lines), encoding="utf-8")
    return target


def persist(db, item_id: str, payload: dict) -> Transcript:
    record = db.get(Transcript, item_id)
    if record is None:
        record = Transcript(item_id=item_id)
        db.add(record)
    record.language = payload.get("language") or ""
    record.source = payload.get("source") or ""
    record.timestamps_trusted = bool(payload.get("timestamps_trusted"))
    record.full_text = payload.get("full_text") or ""
    record.segments = json.dumps(payload.get("segments") or [], ensure_ascii=False)
    record.created_at = utcnow()
    db.flush()
    return record


def rename_speaker(db, item_id: str, speaker: str, name: str, revision: str) -> bool:
    record = db.get(Transcript, item_id)
    if record is None or record.created_at.isoformat() != revision:
        return False
    original = record.segments
    try:
        segments = json.loads(original)
    except ValueError:
        return False
    matching = [segment for segment in segments if segment.get("speaker") == speaker]
    if not matching:
        return False
    for segment in matching:
        if name:
            segment["speaker_name"] = name
        else:
            segment.pop("speaker_name", None)
    return db.execute(
        update(Transcript).where(
            Transcript.item_id == item_id, Transcript.created_at == record.created_at,
            Transcript.segments == original,
        ).values(segments=json.dumps(segments, ensure_ascii=False))
    ).rowcount == 1


def load(db, item_id: str) -> dict | None:
    record = db.get(Transcript, item_id)
    if record is None:
        return None
    try:
        segments = json.loads(record.segments)
    except ValueError:
        segments = []
    return {
        "item_id": item_id,
        "revision": record.created_at.isoformat(),
        "language": record.language,
        "source": record.source,
        "timestamps_trusted": bool(record.timestamps_trusted),
        "full_text": record.full_text,
        "segments": segments,
    }
