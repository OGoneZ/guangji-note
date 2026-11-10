"""Regressions from the independent review; all data and media are isolated."""
import json
from unittest.mock import Mock

import ffmpeg
import pytest
import yt_dlp
from sqlalchemy import select

from app.db.engine import SessionLocal
from app.db.models.library import Job, LibraryItem
from app.models.transcriber_model import TranscriptResult, TranscriptSegment
from app.services import archive_service, job_service, note_service, storage, transcript_service
from tests.test_archive_jobs import make_mp4, _seed_existing_archive
from tests.test_notes_and_search import provider, _fake_gpt  # noqa: F401

URL = 'https://www.bilibili.com/video/BV1u9em63E2q'


def text(source='platform-subtitles'):
    return TranscriptResult('zh', '第一句。第二句。',
                            [TranscriptSegment(0, 1, '第一句。'), TranscriptSegment(1, 2, '第二句。')],
                            {'_guangji': {'source': source, 'timestamps_available': True}})


def drain():
    """Run the real claim/dispatch/commit path, not the UI's pre-seeded records."""
    for _ in range(20):
        with SessionLocal() as db:
            job = job_service._claim(db)
            key = job.id if job else None
            db.commit()
        if key is None:
            return
        job_service.execute_job(key)
    pytest.fail('job queue did not drain')


def test_fresh_video_collect_to_note_uses_subtitles_without_audio(client, monkeypatch, provider):
    monkeypatch.setattr(transcript_service, 'platform_subtitles', lambda *_: text())
    audio = Mock(side_effect=AssertionError('subtitles must avoid ASR/audio download'))
    monkeypatch.setattr(archive_service, 'download_audio', audio)
    monkeypatch.setattr(note_service, 'GPTFactory', _fake_gpt('# 字幕笔记'))
    response = client.post('/api/library/items', json={'url': URL, 'note': True})
    item_id = response.json()['data']['item']['id']
    with SessionLocal() as db:
        assert {j.kind for j in db.execute(select(Job)).scalars()} == {'transcript', 'note'}
    drain()
    detail = client.get(f'/api/library/items/{item_id}').json()['data']
    assert detail['transcript_status'] == detail['note_status'] == 'ready'
    assert detail['archive_status'] == 'none'
    assert client.get(f'/api/library/items/{item_id}/notes').json()['data']
    audio.assert_not_called()


@pytest.mark.parametrize('already_archived', [False, True])
def test_note_only_asr_uses_audio_or_existing_video_without_rearchiving(client, monkeypatch, provider, already_archived):
    item_id = client.post('/api/library/items', json={'url': URL}).json()['data']['item']['id']
    monkeypatch.setattr(transcript_service, 'platform_subtitles', lambda *_: None)
    if already_archived:
        video = _seed_existing_archive(item_id)
        original = video.read_bytes()
    def audio_download(platform, url, scratch, **kwargs):
        target = scratch / 'audio.m4a'
        target.write_bytes(b'fake audio boundary')
        return target
    audio = Mock(side_effect=audio_download)
    monkeypatch.setattr(archive_service, 'download_audio', audio)
    asr = Mock()
    asr.transcript.return_value = text('remote-asr')
    monkeypatch.setattr(transcript_service, 'get_transcriber', lambda **_: asr)
    monkeypatch.setattr(note_service, 'GPTFactory', _fake_gpt('# ASR笔记'))
    client.post(f'/api/library/items/{item_id}/notes', json={})
    drain()
    detail = client.get(f'/api/library/items/{item_id}').json()['data']
    assert detail['note_status'] == detail['transcript_status'] == 'ready'
    asr.transcript.assert_called_once()
    assert audio.call_count == (0 if already_archived else 1)
    assert not list(storage.work_root().iterdir())
    if already_archived:
        assert video.read_bytes() == original
    else:
        assert not (storage.item_dir(item_id) / 'media/video.mp4').exists()


def test_fresh_archive_and_note_complete_from_empty_content(client, monkeypatch, provider):
    monkeypatch.setattr(transcript_service, 'platform_subtitles', lambda *_: text())
    monkeypatch.setattr(note_service, 'GPTFactory', _fake_gpt('# 全流程笔记'))
    def download(platform, url, scratch, **kwargs):
        return make_mp4(scratch / 'video.mp4')
    monkeypatch.setattr(archive_service, 'download_media', download)
    response = client.post('/api/library/items', json={'url': URL, 'archive': True, 'note': True})
    item_id = response.json()['data']['item']['id']
    drain()
    detail = client.get(f'/api/library/items/{item_id}').json()['data']
    assert detail['note_status'] == detail['archive_status'] == detail['transcript_status'] == 'ready'
    manifest = json.loads((storage.item_dir(item_id) / 'manifest.json').read_text())
    video = storage.item_dir(item_id) / 'media/video.mp4'
    assert manifest['files']['media/video.mp4']['sha256'] == archive_service.sha256_of(video)


@pytest.mark.parametrize("retry_kind", ["note", "transcript"])
def test_note_waits_for_running_transcript_and_recovers_after_dependency_failure(client, monkeypatch, provider, retry_kind):
    response = client.post('/api/library/items', json={'url': URL, 'note': True})
    item_id = response.json()['data']['item']['id']
    with SessionLocal() as db:
        child = job_service._claim(db)
        assert child.kind == 'transcript'
        child_id = child.id
        db.commit()
    with SessionLocal() as db:
        assert job_service._claim(db) is None
        db.commit()
    job_service._finish(child_id, 'failed', stage='failed', code='transcription_failed', archive_status='failed')
    drain()
    with SessionLocal() as db:
        parent = db.execute(select(Job).where(Job.item_id == item_id, Job.kind == 'note')).scalar_one()
        assert parent.status == 'failed' and parent.error_code == 'dependency_failed'
        parent_id = parent.id
    monkeypatch.setattr(transcript_service, 'platform_subtitles', lambda *_: text())
    monkeypatch.setattr(note_service, 'GPTFactory', _fake_gpt('# 恢复笔记'))
    retry_id = parent_id if retry_kind == "note" else child_id
    assert client.post(f'/api/library/jobs/{retry_id}/retry').status_code == 200
    drain()
    assert client.get(f'/api/library/items/{item_id}').json()['data']['note_status'] == 'ready'


def test_queued_cancel_is_terminal_and_retryable(client):
    response = client.post('/api/library/items', json={'url': URL, 'archive': True})
    item_id = response.json()['data']['item']['id']
    key = response.json()['data']['jobs'][0]['id']
    canceled = client.post(f'/api/library/jobs/{key}/cancel').json()['data']
    assert canceled['status'] == 'canceled'
    assert client.get(f'/api/library/items/{item_id}').json()['data']['archive_status'] == 'canceled'
    drain()
    retried = client.post(f'/api/library/jobs/{key}/retry').json()['data']
    assert retried['status'] == 'queued' and not retried['cancel_requested']


def test_pre_upgrade_queued_cancel_is_repaired_without_claim(client):
    response = client.post('/api/library/items', json={'url': URL, 'archive': True})
    key = response.json()['data']['jobs'][0]['id']
    with SessionLocal() as db:
        db.get(Job, key).cancel_requested = True
        db.commit()
    drain()
    with SessionLocal() as db:
        assert db.get(Job, key).status == 'canceled'


def test_raw_cookie_becomes_a_parseable_private_netscape_file(tmp_path, monkeypatch):
    monkeypatch.setattr(archive_service.CookieConfigManager, 'get', lambda *_: 'SESSDATA=test-value; bili_jct=test-csrf;')
    options = archive_service._ydl_options('bilibili', tmp_path)
    with yt_dlp.YoutubeDL(options) as ydl:
        cookies = {cookie.name: cookie for cookie in ydl.cookiejar}
        assert 'SESSDATA=test-value' in ydl.cookiejar.get_cookie_header(URL)
    assert cookies['SESSDATA'].value == 'test-value'
    assert cookies['bili_jct'].domain == '.bilibili.com'
    assert (tmp_path / 'cookies.txt').stat().st_mode & 0o777 == 0o600


def test_truncated_mp4_header_cannot_pass_decode_or_reuse(client):
    item_id = client.post('/api/library/items', json={'url': URL}).json()['data']['item']['id']
    video = _seed_existing_archive(item_id, seconds=4)
    original = video.read_bytes()
    with video.open('r+b') as handle:
        handle.truncate(len(original) // 2)
    assert float(ffmpeg.probe(str(video))['format']['duration']) == 4
    with pytest.raises(archive_service.ArchiveError, match='解码'):
        archive_service.validate_media(video, 4)
    assert archive_service.existing_archive(item_id, 4) is None
    assert video.exists()  # Detect corruption without deleting the user's file.


def test_same_size_hash_mismatch_is_not_reused(client):
    item_id = client.post('/api/library/items', json={'url': URL}).json()['data']['item']['id']
    video = _seed_existing_archive(item_id)
    original = video.read_bytes()
    video.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    assert archive_service.existing_archive(item_id, 2) is None


@pytest.mark.parametrize('duration', [float('nan'), float('inf'), 0, -1])
def test_nonfinite_or_invalid_duration_is_rejected(tmp_path, monkeypatch, duration):
    monkeypatch.setattr(archive_service, 'probe_media', lambda _: {'duration': duration})
    with pytest.raises(archive_service.ArchiveError):
        archive_service.validate_media(tmp_path / 'fake.mp4', None)
