"""Shared subtitle-first policy for web tasks and the archive CLI."""
from dataclasses import asdict
import json
import logging
from pathlib import Path

from app.models.transcriber_model import TranscriptResult, TranscriptSegment

logger = logging.getLogger(__name__)


def is_remote_asr(data):
    raw = data.get('raw') or {}
    return isinstance(raw, dict) and raw.get('_guangji', {}).get('source') == 'remote-asr'


def validate_cache(data, *, asr_first=False, require_timestamps=False):
    remote = is_remote_asr(data)
    if asr_first and not remote:
        raise ValueError('ASR-only mode requires a remote-ASR cache')
    if remote:
        meta = data['raw']['_guangji']
        if meta.get('normalize_numbers') is not False:
            raise ValueError('Remote ASR cache predates the number-normalization fix')
        if require_timestamps and not meta.get('timestamps_available'):
            raise ValueError('Cached ASR has no requested timestamps')
    if not data.get('full_text', '').strip() or not data.get('segments'):
        raise ValueError('Transcript cache is empty')


def resolve_transcript(cache_path, fetch_subtitles, transcribe=None, *, asr_first=False,
                       refresh=False, require_timestamps=False):
    """Prefer subtitle cache/platform subtitles; use ASR cache or inference last.

    A None transcribe callback permits checking subtitles before audio download.
    A None fetch callback means the caller has already checked platform subtitles.
    """
    path = Path(cache_path)
    cached = None
    if path.exists() and not refresh:
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
            validate_cache(data, asr_first=asr_first, require_timestamps=require_timestamps)
            cached = TranscriptResult(language=data.get('language'), full_text=data['full_text'],
                                      segments=[TranscriptSegment(**s) for s in data['segments']], raw=data.get('raw'))
            if not is_remote_asr(data):
                return cached
        except (ValueError, TypeError, KeyError, OSError):
            logger.info('忽略不符合当前策略的转写缓存: %s', path.name)
    if not asr_first and fetch_subtitles is not None:
        try:
            subtitle = fetch_subtitles()
            if subtitle and subtitle.full_text.strip() and subtitle.segments:
                raw = subtitle.raw if isinstance(subtitle.raw, dict) else {}
                subtitle.raw = {**raw, '_guangji': {'source': 'platform-subtitles', 'timestamps_available': True}}
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(asdict(subtitle), ensure_ascii=False, indent=2), encoding='utf-8')
                return subtitle
        except Exception as exc:
            logger.warning('平台字幕不可用，将使用 ASR 兜底: %s', exc)
    if cached is not None:
        return cached
    if transcribe is None:
        return None
    result = transcribe()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(result), ensure_ascii=False, indent=2), encoding='utf-8')
    return result
