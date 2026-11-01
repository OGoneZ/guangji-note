import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.services import video_archive


def test_archive_is_playable_complete_and_reusable(tmp_path, monkeypatch):
    source = tmp_path / 'results' / 'BVexample'
    source.mkdir(parents=True)
    (source / 'audio_metadata.json').write_text(json.dumps({
        'title': '<script>unsafe title</script>', 'video_id': 'BVexample', 'duration': 10,
        'raw_info': {'webpage_url': 'https://www.bilibili.com/video/BVexample'},
    }))
    (source / 'transcript.json').write_text(json.dumps({
        'raw': {'_guangji': {'timestamps_available': True}},
        'segments': [{'start': .5, 'end': 2.5, 'text': '五六只。'}],
    }))
    (source / 'transcript.txt').write_text('五六只。')
    (source / 'summary.md').write_text('保留原始数字范围。')
    downloads = []

    class Downloader:
        def download_archive(self, url, output_dir):
            downloads.append(url)
            p = Path(output_dir) / 'video.mp4'
            p.write_bytes(b'complete-video-fixture')
            return str(p)

    monkeypatch.setattr(video_archive, 'BilibiliDownloader', Downloader)
    monkeypatch.setattr(video_archive.ffmpeg, 'probe', lambda _: {
        'streams': [{'codec_type': 'video', 'width': 1920, 'height': 1080}, {'codec_type': 'audio'}],
        'format': {'duration': '10'},
    })
    target = video_archive.archive_result(source, tmp_path / 'archive')
    manifest = json.loads((target / 'manifest.json').read_text())
    assert manifest['files']['video.mp4']['sha256'] == video_archive.sha256(target / 'video.mp4')
    assert '00:00:00,500 --> 00:00:02,500' in (target / 'subtitles.srt').read_text()
    assert '&lt;script&gt;unsafe title' in (target / 'index.html').read_text()
    video_archive.archive_result(source, tmp_path / 'archive')
    assert len(downloads) == 1
    (target / 'video.mp4').write_bytes(b'corrupted')
    with pytest.raises(ValueError, match='校验不符'):
        video_archive.archive_result(source, tmp_path / 'archive')
    assert (target / 'video.mp4').read_bytes() == b'corrupted'


@pytest.mark.parametrize('streams,duration', [
    ([{'codec_type': 'video'}], 10),
    ([{'codec_type': 'audio'}], 10),
    ([{'codec_type': 'video'}, {'codec_type': 'audio'}], 1),
    ([{'codec_type': 'video'}, {'codec_type': 'audio'}], 'nan'),
])
def test_archive_rejects_silent_audio_only_or_partial_media(monkeypatch, streams, duration):
    monkeypatch.setattr(video_archive.ffmpeg, 'probe', lambda _: {
        'streams': streams, 'format': {'duration': duration},
    })
    with pytest.raises(ValueError):
        video_archive.validate_video('video.mp4', 10)
