"""Exercise the real web task orchestrator without network/model inference."""
from pathlib import Path
import sys
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@pytest.mark.parametrize('has_subtitles', [True, False])
def test_web_avoids_audio_and_asr_when_subtitles_exist(tmp_path, monkeypatch, has_subtitles):
    from app.services import note
    from app.models.transcriber_model import TranscriptResult, TranscriptSegment
    from app.models.audio_model import AudioDownloadResult
    monkeypatch.setenv('ASR_FIRST', 'false')
    monkeypatch.setenv('REMOTE_ASR_TIMESTAMPS', 'true')
    monkeypatch.setattr(note, 'NOTE_OUTPUT_DIR', tmp_path)
    subtitle = TranscriptResult('zh', '字幕原文', [TranscriptSegment(0, 3, '字幕原文')], {'source': 'bilibili_subtitle'})
    fallback = TranscriptResult('zh', 'ASR原文', [TranscriptSegment(0, 3, 'ASR原文')],
                                {'_guangji': {'source': 'remote-asr', 'normalize_numbers': False, 'timestamps_available': True}})
    downloader = Mock()
    downloader.download_subtitles.return_value = subtitle if has_subtitles else None
    generator = note.NoteGenerator.__new__(note.NoteGenerator)
    generator.transcriber_type = 'remote-asr'
    generator.transcriber = Mock()
    generator.transcriber.transcript.return_value = fallback
    generator.video_path = None
    generator.video_img_urls = []
    generator._get_downloader = Mock(return_value=downloader)
    generator._get_gpt = Mock(return_value=object())
    generator._update_status = Mock()
    generator._save_metadata = Mock()
    generator._download_media = Mock(return_value=AudioDownloadResult('audio.mp3', '标题', 3, None, 'bilibili', 'BV1xx411c7mD', {}))
    generator._summarize_text = Mock(return_value='总结')
    result = generator.generate('https://www.bilibili.com/video/BV1xx411c7mD', 'bilibili', task_id='test')
    assert result is not None
    assert result.transcript.full_text == ('字幕原文' if has_subtitles else 'ASR原文')
    assert generator._download_media.call_args.kwargs['skip_download'] is has_subtitles
    downloader.download_subtitles.assert_called_once()
    if has_subtitles:
        generator.transcriber.transcript.assert_not_called()
    else:
        generator.transcriber.transcript.assert_called_once_with(file_path='audio.mp3')
