import json
from datetime import timedelta
from sqlalchemy import select

from app.db.engine import SessionLocal
from app.db.models.library import Job, LibraryItem, utcnow
from app.services import archive_service, job_service
from app.services.processing_progress import report, reporting
from tests.test_archive_jobs import make_mp4
from tests.test_notes_and_search import provider  # noqa: F401 - shared fixture
from tests.test_review_regressions import drain

URL = 'https://www.bilibili.com/video/BV1HWJa61E9M'


def test_download_reports_measured_progress_without_metadata_leak(tmp_path):
    events = []
    with reporting(lambda stage, details: events.append((stage, details))):
        archive_service._download_progress(tmp_path)({
            'downloaded_bytes': 50, 'total_bytes': 200, 'speed': 10, 'eta': 15,
            'info_dict': {'title': '真实标题', 'uploader': '作者', 'duration': 100, 'cookie': 'private',
                          'format_id': '30080', 'url': 'https://cdn.example/video?token=private'},
        })
    assert events[0][1]['percent'] == 25
    assert events[0][1]['format_id'] == '30080'
    assert events[0][1]['cdn'] == 'cdn.example'
    assert 'token=private' not in json.dumps(events)
    metadata = json.loads((tmp_path / 'source.json').read_text())
    assert metadata['title'] == '真实标题'
    assert 'cookie' not in metadata


def test_archive_backfills_metadata_and_search_before_publishing(client, monkeypatch):
    data = client.post('/api/library/items', json={'url': URL, 'archive': True}).json()['data']
    item_id = data['item']['id']
    monkeypatch.setattr(archive_service, 'fetch_metadata', lambda *_: {'title': '长视频的真实标题', 'author': '作者', 'duration': 2})
    def download(platform, url, scratch, **kwargs):
        report('downloading', downloaded_bytes=500, total_bytes=1000, percent=50)
        with SessionLocal() as db:
            item = db.get(LibraryItem, item_id)
            assert item.title == '长视频的真实标题'
            job = db.execute(select(Job).where(Job.item_id == item_id)).scalar_one()
            assert job_service.job_dto(job)['progress']['percent'] == 50
        return make_mp4(scratch / 'video.mp4')
    monkeypatch.setattr(archive_service, 'download_media', download)
    drain()
    detail = client.get(f'/api/library/items/{item_id}').json()['data']
    assert detail['archive_status'] == 'ready'
    assert detail['title'] == '长视频的真实标题' and detail['author'] == '作者'
    assert client.get('/api/library/items', params={'q': '长视频的真实标题'}).json()['data']['items']


def test_backfill_never_overwrites_user_title_and_author(client):
    item_id = client.post('/api/library/items', json={'url': URL, 'title': '自己的标题', 'author': '自定作者'}).json()['data']['item']['id']
    with SessionLocal() as db:
        item = db.get(LibraryItem, item_id)
        job_service._apply_metadata(db, item, {'title': '平台标题', 'author': '平台作者'})
        assert item.title == '自己的标题'
        assert item.author == '自定作者'


def test_retry_resets_stale_progress(client):
    data = client.post('/api/library/items', json={'url': URL, 'archive': True}).json()['data']
    key = data['jobs'][0]['id']
    with SessionLocal() as db:
        job = db.get(Job, key)
        job.status = 'failed'
        job.payload = json.dumps({'max_height': 720, '_progress': {'stage': 'downloading', 'percent': 88}})
        db.commit()
    result = client.post(f'/api/library/jobs/{key}/retry').json()['data']
    assert result['progress'] == {}
    with SessionLocal() as db:
        assert json.loads(db.get(Job, key).payload)['max_height'] == 720


def test_explicit_alignment_failure_still_finishes_transcript_and_note(client, monkeypatch, provider):
    from app.transcriber import remote_asr
    from app.transcriber.remote_asr import RemoteASRTranscriber
    from app.services import transcript_service, note_service
    from tests.test_notes_and_search import _fake_gpt
    adapter = RemoteASRTranscriber(url='https://asr.example/transcribe')
    adapter.timestamps = True
    monkeypatch.setattr(remote_asr.ffmpeg, 'probe', lambda _: {'format': {'duration': '10'}})
    monkeypatch.setattr(adapter, '_upload', lambda _: {
        'text': '完整识别文本，时间戳对齐失败。', 'language': 'Chinese', 'segments': [],
        'timestamps_available': False, 'timestamp_error': {'code': 'alignment_failed'},
    })
    monkeypatch.setattr(transcript_service, 'get_transcriber', lambda **_: adapter)
    monkeypatch.setattr(transcript_service, 'platform_subtitles', lambda *_: None)
    def audio(platform, url, scratch, **kwargs):
        target = scratch / 'audio.mp3'
        target.write_bytes(b'isolated audio fixture')
        return target
    monkeypatch.setattr(archive_service, 'download_audio', audio)
    monkeypatch.setattr(note_service, 'GPTFactory', _fake_gpt('# 保留文本生成的笔记'))
    item_id = client.post('/api/library/items', json={'url': URL, 'note': True}).json()['data']['item']['id']
    drain()
    detail = client.get(f'/api/library/items/{item_id}').json()['data']
    assert detail['transcript_status'] == detail['note_status'] == 'ready'
    transcript = client.get(f'/api/library/items/{item_id}/transcript').json()['data']
    assert transcript['full_text'] == '完整识别文本，时间戳对齐失败。'
    assert transcript['timestamps_trusted'] is False
    assets = client.get(f'/api/library/items/{item_id}/assets').json()['data']
    assert not any(asset['kind'] == 'subtitle' for asset in assets)
