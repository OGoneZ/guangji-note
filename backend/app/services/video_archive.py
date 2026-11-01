"""Durable video + notes bundle, independent of the upstream platform."""
from datetime import datetime, timezone
import hashlib
from html import escape
import json
import math
import os
from pathlib import Path
import shutil
import tempfile

import ffmpeg

from app.downloaders.bilibili_downloader import BilibiliDownloader


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def validate_video(path, expected_duration):
    info = ffmpeg.probe(str(path))
    streams = info.get('streams', [])
    if not any(s.get('codec_type') == 'video' for s in streams):
        raise ValueError('归档文件缺少视频轨道')
    if not any(s.get('codec_type') == 'audio' for s in streams):
        raise ValueError('归档文件缺少音轨，不能作为完整视频归档')
    duration = float(info['format']['duration'])
    expected_duration = float(expected_duration)
    if not all(math.isfinite(v) and v > 0 for v in (duration, expected_duration)) or abs(duration - expected_duration) > max(2, expected_duration * .01):
        raise ValueError('归档视频时长与原视频不符，可能只有预览片段')
    video = next(s for s in streams if s.get('codec_type') == 'video')
    return {'duration': duration, 'width': video.get('width'), 'height': video.get('height')}


def _srt_time(seconds):
    milliseconds = round(seconds * 1000)
    hours, milliseconds = divmod(milliseconds, 3600000)
    minutes, milliseconds = divmod(milliseconds, 60000)
    seconds, milliseconds = divmod(milliseconds, 1000)
    return f'{hours:02}:{minutes:02}:{seconds:02},{milliseconds:03}'


def archive_result(result_dir, archive_root=None):
    source = Path(result_dir).resolve()
    meta = json.loads((source / 'audio_metadata.json').read_text())
    transcript = json.loads((source / 'transcript.json').read_text())
    root = Path(archive_root or os.getenv('VIDEO_ARCHIVE_DIR') or Path(__file__).resolve().parents[3] / 'archive').expanduser().resolve()
    target = root / source.name
    target.mkdir(parents=True, exist_ok=True)
    url = meta['raw_info'].get('webpage_url') or f"https://www.bilibili.com/video/{meta['video_id']}"
    destination = target / 'video.mp4'
    manifest_path = target / 'manifest.json'
    previous = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    if destination.exists():
        expected = previous.get('files', {}).get('video.mp4', {}).get('sha256')
        if expected and sha256(destination) != expected:
            raise ValueError('已有归档视频校验不符，请检查文件；原文件已保留')
    else:
        # Publish only a fully merged, verified file; interrupted downloads stay
        # separate from the retained archive.
        with tempfile.TemporaryDirectory(prefix='.download-', dir=target) as temporary:
            downloaded = Path(BilibiliDownloader().download_archive(url, temporary))
            validate_video(downloaded, meta['duration'])
            downloaded.replace(destination)
    media = validate_video(destination, meta['duration'])
    copied = []
    for name in ['summary.md', 'transcript.txt', 'transcript.timestamped.txt', 'transcript.json', 'asr_response.json', 'subtitle_response.json', 'verification.json']:
        source_kind = (transcript.get('raw') or {}).get('_guangji', {}).get('source')
        if name == 'asr_response.json' and source_kind == 'platform-subtitles':
            continue
        if name == 'subtitle_response.json' and source_kind == 'remote-asr':
            continue
        if (source / name).exists():
            shutil.copy2(source / name, target / name)
            copied.append(name)
    timed = (transcript.get('raw') or {}).get('_guangji', {}).get('timestamps_available', False)
    segments = transcript.get('segments', []) if timed else []
    if segments:
        (target / 'subtitles.srt').write_text('\n\n'.join(
            f"{i}\n{_srt_time(s['start'])} --> {_srt_time(s['end'])}\n{s['text'].strip()}"
            for i, s in enumerate(segments, 1)
        ) + '\n', encoding='utf-8')
        copied.append('subtitles.srt')
    notes = escape((source / 'summary.md').read_text())
    rows = ''.join(f'<p><a href="#t={s["start"]:.3f}">{_srt_time(s["start"])}</a> {escape(s["text"])}</p>' for s in segments)
    page = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>''' + escape(meta['title']) + '''</title><style>
body{font:16px/1.7 system-ui,sans-serif;max-width:1000px;margin:30px auto;padding:0 20px;color:#222;background:#fafafa}
video{width:100%;max-height:70vh;background:#111}pre{white-space:pre-wrap;font:inherit}a{color:#1769aa}details{margin:24px 0}
</style><h1>''' + escape(meta['title']) + '''</h1>
<p>本地归档 · 可离线播放</p><video id="video" controls preload="metadata" src="video.mp4"></video>
<p><a href="summary.md">总结文件</a> · <a href="transcript.txt">转写全文</a> · <a href="manifest.json">来源与校验信息</a></p>
<details open><summary>带时间戳的转写（点击时间跳转）</summary>''' + rows + '''</details>
<details><summary>总结笔记</summary><pre>''' + notes + '''</pre></details>
<script>
const video=document.getElementById('video');
function seek(){const m=location.hash.match(/^#t=([0-9.]+)$/);if(m)video.currentTime=Number(m[1]);}
video.addEventListener('loadedmetadata',seek);window.addEventListener('hashchange',seek);
</script></html>'''
    (target / 'index.html').write_text(page, encoding='utf-8')
    copied.append('index.html')
    manifest = {
        'title': meta['title'], 'video_id': meta['video_id'], 'source_url': url,
        'uploader': meta['raw_info'].get('uploader'),
        'upload_date': meta['raw_info'].get('upload_date'),
        'archived_at': previous.get('archived_at') or datetime.now(timezone.utc).isoformat(),
        'updated_at': datetime.now(timezone.utc).isoformat(),
        'media': media,
        'files': {name: {'bytes': (target / name).stat().st_size, 'sha256': sha256(target / name)}
                  for name in ['video.mp4', *copied]},
    }
    temporary_manifest = manifest_path.with_suffix('.json.tmp')
    temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary_manifest.replace(manifest_path)
    return target
