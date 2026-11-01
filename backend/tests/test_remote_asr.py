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
