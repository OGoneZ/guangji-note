from dataclasses import asdict
import json
from pathlib import Path
import sys
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.models.transcriber_model import TranscriptResult, TranscriptSegment
from app.services.transcript_policy import resolve_transcript


def transcript(text, source):
    return TranscriptResult('zh', text, [TranscriptSegment(0, 2, text)],
                            {'_guangji': {'source': source, 'normalize_numbers': False, 'timestamps_available': True}})


def cached(tmp_path, result):
    path = tmp_path / 'transcript.json'
    path.write_text(json.dumps(asdict(result)))
    return path


def test_subtitles_avoid_asr_entirely(tmp_path):
    asr = Mock(side_effect=AssertionError('ASR must not run'))
    result = resolve_transcript(tmp_path / 't.json', lambda: transcript('字幕', 'bilibili_subtitle'), asr,
                                require_timestamps=True)
    assert result.full_text == '字幕'
    assert result.raw['_guangji']['source'] == 'platform-subtitles'
    asr.assert_not_called()


def test_existing_asr_does_not_hide_available_subtitles(tmp_path):
    path = cached(tmp_path, transcript('旧ASR', 'remote-asr'))
    asr = Mock()
    result = resolve_transcript(path, lambda: transcript('平台字幕', 'bilibili_subtitle'), asr)
    assert result.full_text == '平台字幕'
    assert json.loads(path.read_text())['full_text'] == '平台字幕'
    asr.assert_not_called()


@pytest.mark.parametrize('unavailable', ['missing', 'error'])
def test_no_subtitles_reuses_valid_asr_cache(tmp_path, unavailable):
    path = cached(tmp_path, transcript('缓存ASR', 'remote-asr'))
    fetch = Mock(return_value=None) if unavailable == 'missing' else Mock(side_effect=RuntimeError('unavailable'))
    asr = Mock()
    assert resolve_transcript(path, fetch, asr).full_text == '缓存ASR'
    fetch.assert_called_once()
    asr.assert_not_called()


def test_no_subtitles_or_cache_calls_remote_asr_once(tmp_path):
    asr = Mock(return_value=transcript('兜底ASR', 'remote-asr'))
    assert resolve_transcript(tmp_path / 't.json', lambda: None, asr).full_text == '兜底ASR'
    asr.assert_called_once()


def test_subtitle_cache_not_rejected_for_remote_engine_timestamps(tmp_path):
    result = transcript('缓存字幕', 'bilibili_subtitle')
    result.raw = {'source': 'bilibili_subtitle'}
    path = cached(tmp_path, result)
    fetch, asr = Mock(), Mock()
    assert resolve_transcript(path, fetch, asr, require_timestamps=True).full_text == '缓存字幕'
    fetch.assert_not_called()
    asr.assert_not_called()


def test_old_normalized_asr_cache_is_not_reused(tmp_path):
    old = transcript('56只', 'remote-asr')
    old.raw['_guangji']['normalize_numbers'] = True
    path = cached(tmp_path, old)
    asr = Mock(return_value=transcript('五六只', 'remote-asr'))
    assert resolve_transcript(path, lambda: None, asr).full_text == '五六只'
    asr.assert_called_once()


def test_explicit_asr_only_is_an_opt_in_diagnostic(tmp_path):
    fetch = Mock()
    asr = Mock(return_value=transcript('ASR', 'remote-asr'))
    assert resolve_transcript(tmp_path / 't.json', fetch, asr, asr_first=True).full_text == 'ASR'
    fetch.assert_not_called()
    asr.assert_called_once()
