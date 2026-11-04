from pathlib import Path
import sys

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app.transcriber.remote_asr import RemoteASRTranscriber


def _meta(result):
    """Read the 广记 provenance block; raw is optional on TranscriptResult."""
    assert result.raw is not None
    return result.raw["_guangji"]


def test_text_only_uses_file_boundary_without_claiming_sentence_timestamps():
    result = RemoteASRTranscriber.parse_response({"text": "中文转写"}, duration=346.7)
    assert result.full_text == "中文转写"
    assert [(s.start, s.end) for s in result.segments] == [(0, 346.7)]
    assert _meta(result)["timestamps_available"] is False


def test_timed_response_preserves_service_timestamps():
    result = RemoteASRTranscriber.parse_response({
        "language": "zh", "segments": [{"start": 1.2, "end": 3.4, "text": "内容"}],
    })
    assert result.full_text == "内容"
    assert result.segments[0].start == 1.2
    assert _meta(result)["timestamps_available"] is True


@pytest.mark.parametrize("data", [{"text": " "}, {}, {"text": ["invalid"]},
    {"text": "x", "segments": [{"start": 4, "end": 1, "text": "x"}]}])
def test_invalid_response_fails_instead_of_generating_an_empty_note(data):
    with pytest.raises(ValueError):
        RemoteASRTranscriber.parse_response(data)


@pytest.mark.parametrize("timed", [False, True])
def test_upload_uses_configured_endpoint_and_normalizes_response(tmp_path, monkeypatch, timed):
    from app.transcriber import remote_asr

    audio = tmp_path / "sample.mp3"
    audio.write_bytes(b"audio fixture")
    calls = []
    monkeypatch.setenv("REMOTE_ASR_TIMESTAMPS", str(timed).lower())

    def handle(request):
        calls.append(request)
        assert str(request.url) == "https://asr.example/v1/audio/transcriptions"
        assert b'name="file"' in request.content
        assert b"audio fixture" in request.content
        assert b'name="timestamps"' in request.content
        assert b'name="normalize_numbers"' in request.content
        payload: dict = {"text": "真实接口格式"}
        if timed:
            payload.update(language="Chinese", segments=[{"start": .1, "end": 2, "text": "真实接口格式"}])
        return httpx.Response(200, json=payload)

    original_client = httpx.Client
    monkeypatch.setattr(remote_asr.httpx, "Client", lambda **kwargs: original_client(
        transport=httpx.MockTransport(handle), **kwargs,
    ))
    monkeypatch.setattr(remote_asr.ffmpeg, "probe", lambda _: {"format": {"duration": "10"}})
    result = RemoteASRTranscriber(url="https://asr.example/v1/audio/transcriptions").transcript(audio)
    assert len(calls) == 1
    assert result.full_text == "真实接口格式"
    assert result.raw is not None
    assert _meta(result)["timestamps_available"] is timed
    assert _meta(result)["normalize_numbers"] is False


def test_long_audio_is_split_and_offsets_are_global(tmp_path, monkeypatch):
    monkeypatch.setenv('REMOTE_ASR_CHUNK_SECONDS', '300')
    monkeypatch.setenv('REMOTE_ASR_DIARIZATION', 'false')
    from app.transcriber import remote_asr
    from app.services.processing_progress import reporting
    audio = tmp_path / 'long.wav'
    audio.write_bytes(b'audio')
    monkeypatch.setattr(remote_asr.ffmpeg, 'probe', lambda _: {'format': {'duration': '710'}})
    monkeypatch.setenv('REMOTE_ASR_TIMESTAMPS', 'true')
    adapter = RemoteASRTranscriber(url='https://asr.example/transcribe')
    parts = []
    def encode(source, target, offset, duration):
        parts.append((offset, duration))
        target.write_bytes(b'compressed')
        return target
    monkeypatch.setattr(adapter, '_audio_part', encode)
    monkeypatch.setattr(adapter, '_upload', lambda _: {'text': '片段', 'segments': [{'start': 1, 'end': 3, 'text': '片段'}]})
    events = []
    with reporting(lambda stage, details: events.append((stage, details))):
        result = adapter.transcript(audio)
    assert parts == [(0, 300), (300, 300), (600, 110)]
    assert [(segment.start, segment.end) for segment in result.segments] == [(1, 3), (301, 303), (601, 603)]
    assert result.full_text == '片段\n片段\n片段'
    assert _meta(result)['timestamps_available'] is True
    assert events[-1][1]['percent'] == 100
    assert not parts or not list(tmp_path.glob('*.mp3'))


def test_413_splits_rejected_body_but_timeout_is_not_retried(tmp_path, monkeypatch):
    monkeypatch.setenv('REMOTE_ASR_CHUNK_SECONDS', '300')
    monkeypatch.setenv('REMOTE_ASR_TIMESTAMPS', 'false')
    from app.transcriber import remote_asr
    audio = tmp_path / 'audio.wav'
    audio.write_bytes(b'audio')
    monkeypatch.setattr(remote_asr.ffmpeg, 'probe', lambda _: {'format': {'duration': '120'}})
    adapter = RemoteASRTranscriber(url='https://asr.example/transcribe')
    lengths = {}
    def encode(source, target, offset, duration):
        lengths[str(target)] = duration
        target.write_bytes(b'small')
        return target
    monkeypatch.setattr(adapter, '_audio_part', encode)
    calls = []
    def upload(path):
        calls.append(path)
        if path == audio:
            raise httpx.HTTPStatusError('too large', request=httpx.Request('POST', adapter.url), response=httpx.Response(413))
        return {'text': '没有逐句时间戳'}
    monkeypatch.setattr(adapter, '_upload', upload)
    result = adapter.transcript(audio)
    assert len(calls) == 3  # Original rejected, two smaller accepted chunks.
    assert _meta(result)['timestamps_available'] is False
    assert [(s.start, s.end) for s in result.segments] == [(0, 60), (60, 120)]
    calls.clear()
    def timeout(path):
        calls.append(path)
        raise httpx.ReadTimeout('inference may still be running')
    monkeypatch.setattr(adapter, '_upload', timeout)
    with pytest.raises(httpx.ReadTimeout):
        adapter.transcript(audio)
    assert len(calls) == 1


def test_audio_chunk_encoder_creates_small_playable_mp3(tmp_path):
    import subprocess
    from app.transcriber import remote_asr
    audio = tmp_path / 'audio.wav'
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440',
                    '-t', '3', '-y', str(audio)], check=True)
    target = RemoteASRTranscriber._audio_part(audio, tmp_path / 'part.mp3', 1, 1)
    info = remote_asr.ffmpeg.probe(str(target))
    assert .9 <= float(info['format']['duration']) <= 1.2
    assert target.stat().st_size < audio.stat().st_size


def test_retry_reuses_completed_parts_after_server_error(tmp_path, monkeypatch):
    monkeypatch.setenv('REMOTE_ASR_CHUNK_SECONDS', '300')
    from app.transcriber import remote_asr
    monkeypatch.setenv('REMOTE_ASR_TIMESTAMPS', 'false')
    audio = tmp_path / 'audio.wav'
    audio.write_bytes(b'unique-input')
    monkeypatch.setattr(remote_asr.ffmpeg, 'probe', lambda _: {'format': {'duration': '601'}})
    adapter = RemoteASRTranscriber(url='https://asr.example/transcribe', cache_dir=tmp_path / 'cache')
    calls = []
    failing = True
    def encode(source, target, offset, duration):
        target.write_bytes(str(offset).encode())
        return target
    def upload(part):
        offset = float(part.read_bytes())
        calls.append(offset)
        if failing and offset == 300:
            raise httpx.HTTPStatusError('server error', request=httpx.Request('POST', adapter.url), response=httpx.Response(500))
        return {'text': f'段落{offset}'}
    monkeypatch.setattr(adapter, '_audio_part', encode)
    monkeypatch.setattr(adapter, '_upload', upload)
    with pytest.raises(ValueError, match='5:00.*HTTP 500'):
        adapter.transcript(audio)
    assert calls == [0, 300]  # No blind retry of server errors.
    failing = False
    result = adapter.transcript(audio)
    assert calls == [0, 300, 300, 600]  # First accepted part is never uploaded again.
    assert len(result.segments) == 3
    assert result.segments[1].start == 300


def test_temp_asr_recovers_after_disconnect_without_resending_finished_parts(tmp_path, monkeypatch):
    from app.services.processing_progress import reporting
    from app.transcriber import remote_asr

    audio = tmp_path / "audio.wav"
    audio.write_bytes(b"audio")
    monkeypatch.setenv("REMOTE_ASR_CHUNK_SECONDS", "60")
    monkeypatch.setenv("REMOTE_ASR_TIMESTAMPS", "false")
    monkeypatch.setattr(remote_asr.ffmpeg, "probe", lambda _: {"format": {"duration": "120"}})
    delays = []
    monkeypatch.setattr(remote_asr.time, "sleep", delays.append)
    adapter = RemoteASRTranscriber(url="https://asr.example/v1/audio/transcriptions/temp")
    calls = []
    events = []

    def encode(source, target, offset, duration):
        target.write_bytes(str(offset).encode())
        return target

    def upload(part):
        calls.append(float(part.read_bytes()))
        if len(calls) == 2:
            raise httpx.RemoteProtocolError("disconnected")
        if len(calls) == 3:
            raise httpx.HTTPStatusError("restarting", request=httpx.Request("POST", adapter.url),
                                       response=httpx.Response(502))
        return {"text": "转写内容"}

    monkeypatch.setattr(adapter, "_audio_part", encode)
    monkeypatch.setattr(adapter, "_upload", upload)
    with reporting(lambda stage, details: events.append((stage, details))):
        result = adapter.transcript(audio, cache_dir=tmp_path / "cache")

    assert calls == [0, 60, 60, 60]
    assert delays == [3, 8]
    assert [data["completed_seconds"] for stage, data in events if stage == "retrying_asr"] == [60, 60]
    assert [(part.start, part.end) for part in result.segments] == [(0, 60), (60, 120)]


@pytest.mark.parametrize('explicit_warning', [False, True])
def test_requested_timestamps_accept_only_explicit_alignment_failure(tmp_path, monkeypatch, explicit_warning):
    from app.transcriber import remote_asr
    monkeypatch.setenv('REMOTE_ASR_TIMESTAMPS', 'true')
    audio = tmp_path / 'sample.mp3'
    audio.write_bytes(b'audio')
    monkeypatch.setattr(remote_asr.ffmpeg, 'probe', lambda _: {'format': {'duration': '10'}})
    payload = {'text': '完整识别文本', 'segments': [], 'timestamps_available': False}
    if explicit_warning:
        payload['timestamp_error'] = {'code': 'alignment_failed', 'message': '时间戳对齐失败'}
    adapter = RemoteASRTranscriber(url='https://asr.example/transcribe')
    monkeypatch.setattr(adapter, '_upload', lambda _: payload)
    if not explicit_warning:
        with pytest.raises(ValueError, match='requested timestamps'):
            adapter.transcript(audio)
        return
    result = adapter.transcript(audio)
    assert result.full_text == '完整识别文本'
    assert _meta(result)['timestamps_available'] is False
    assert _meta(result)['alignment_failed'] is True
    assert [(s.start, s.end) for s in result.segments] == [(0, 10)]


def test_explicit_unavailable_timestamps_discard_untrusted_segments():
    result = RemoteASRTranscriber.parse_response({
        'text': '完整文本', 'timestamps_available': False,
        'segments': [{'start': -1, 'end': 0, 'text': '不能跳转'}],
        'timestamp_error': {'code': 'alignment_failed'},
    }, duration=10)
    assert _meta(result)['timestamps_available'] is False
    assert [(s.start, s.end, s.text) for s in result.segments] == [(0, 10, '完整文本')]


@pytest.mark.parametrize("unavailable", [False, True])
def test_speakers_use_whole_audio_across_asr_chunks(tmp_path, monkeypatch, unavailable):
    from app.transcriber import remote_asr

    monkeypatch.setenv("REMOTE_ASR_CHUNK_SECONDS", "60")
    monkeypatch.setenv("REMOTE_ASR_TIMESTAMPS", "true")
    monkeypatch.setenv("REMOTE_ASR_DIARIZATION", "true")
    monkeypatch.setattr(remote_asr.ffmpeg, "probe", lambda _: {"format": {"duration": "120"}})
    adapter = RemoteASRTranscriber(url="https://asr.example/v1/audio/transcriptions/temp")
    audio = tmp_path / "interview.wav"
    audio.write_bytes(b"audio")
    encodes = []

    def encode(source, target, offset, duration):
        encodes.append((offset, duration))
        target.write_bytes(b"encoded")
        return target

    def post(url, **kwargs):
        assert url == "https://asr.example/v1/audio/diarizations"
        assert kwargs["files"]["file"][1].read() == b"encoded"
        assert kwargs["data"] == {"num_speakers": "2"}
        if unavailable:
            raise httpx.ConnectError("offline")
        request = httpx.Request("POST", url)
        return httpx.Response(200, request=request, json={"segments": [
            {"start": 0, "end": 3, "speaker": "S1"},
            {"start": 3, "end": 60, "speaker": "S2"},
            {"start": 60, "end": 120, "speaker": "S1"},
        ]})

    monkeypatch.setattr(adapter, "_audio_part", encode)
    monkeypatch.setattr(adapter, "_upload", lambda _: {"text": "甲乙", "segments": [
        {"start": 1, "end": 2, "text": "甲"}, {"start": 2, "end": 4, "text": "乙"},
    ]})
    monkeypatch.setattr(remote_asr.httpx, "post", post)
    result = adapter.transcript(audio, num_speakers=2)
    assert encodes == [(0, 60), (60, 60), (0, 120)]
    assert [s.speaker for s in result.segments] == (
        [None] * 4 if unavailable else ["S1", None, "S1", "S1"]
    )
    assert [s.start for s in result.segments] == [1, 2, 61, 62]
    assert result.full_text == "甲乙\n甲乙"
