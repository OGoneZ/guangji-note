"""HTTP ASR adapter. Missing sentence timestamps stay explicitly unavailable."""
import math
import mimetypes
import os
from pathlib import Path

import ffmpeg
import httpx

from app.models.transcriber_model import TranscriptResult, TranscriptSegment
from app.transcriber.base import Transcriber


class RemoteASRTranscriber(Transcriber):
    def __init__(self, url=None, timeout=None, trust_env=None):
        self.url = url or os.environ.get("REMOTE_ASR_URL", "")
        if not self.url.startswith(("https://", "http://")):
            raise ValueError("REMOTE_ASR_URL must be an HTTP(S) transcription endpoint")
        self.timeout = float(timeout or os.getenv("REMOTE_ASR_TIMEOUT", "1800"))
        self.timestamps = os.getenv("REMOTE_ASR_TIMESTAMPS", "false").lower() == "true"
        self.language = os.getenv("REMOTE_ASR_LANGUAGE", "").strip()
        self.trust_env = (
            os.getenv("REMOTE_ASR_TRUST_ENV", "true").lower() == "true"
            if trust_env is None else trust_env
        )

    @staticmethod
    def parse_response(data, duration=None):
        if not isinstance(data, dict):
            raise ValueError("ASR response must be a JSON object")
        text = data.get("text") or data.get("full_text") or ""
        segments = []
        for item in data.get("segments") or []:
            start, end = float(item["start"]), float(item["end"])
            if not all(math.isfinite(v) for v in (start, end)) or not 0 <= start <= end:
                raise ValueError("ASR returned invalid segment timestamps")
            content = str(item.get("text", "")).strip()
            if content:
                segments.append(TranscriptSegment(start=start, end=end, text=content))
        if not isinstance(text, str):
            raise ValueError("ASR transcript must be text")
        text = text.strip() or " ".join(s.text for s in segments)
        if not text:
            raise ValueError("ASR returned an empty transcript")
        timed = bool(segments)
        # One segment spanning the whole file is a file boundary, not an
        # invented sentence alignment. Consumers must disable precise links.
        if not timed and duration is not None:
            duration = float(duration)
            if not math.isfinite(duration) or duration <= 0:
                raise ValueError("Audio duration must be positive and finite")
            segments = [TranscriptSegment(start=0, end=duration, text=text)]
        raw = {**data, "_guangji": {"source": "remote-asr", "timestamps_available": timed}}
        return TranscriptResult(
            language=data.get("language"), full_text=text, segments=segments, raw=raw,
        )

    def transcript(self, file_path):
        audio = Path(file_path)
        headers = {}
        if os.getenv("REMOTE_ASR_API_KEY"):
            headers["Authorization"] = "Bearer " + os.environ["REMOTE_ASR_API_KEY"]
        # No automatic POST retries: a timeout may leave inference running.
        fields = {"timestamps": str(self.timestamps).lower(), "normalize_numbers": "false"}
        if self.language:
            fields["language"] = self.language
        with httpx.Client(
            trust_env=self.trust_env,
            timeout=httpx.Timeout(self.timeout, connect=30),
        ) as client, audio.open("rb") as handle:
            response = client.post(
                self.url, headers=headers,
                data=fields,
                files={"file": (audio.name, handle, mimetypes.guess_type(audio.name)[0] or "application/octet-stream")},
            )
            response.raise_for_status()
            data = response.json()
        duration = float(ffmpeg.probe(str(audio))["format"]["duration"])
        result = self.parse_response(data, duration=duration)
        if self.timestamps and not result.raw["_guangji"]["timestamps_available"]:
            raise ValueError("ASR did not return the requested timestamps")
        result.raw["_guangji"]["normalize_numbers"] = False
        return result
