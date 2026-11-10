"""HTTP ASR adapter. Missing sentence timestamps stay explicitly unavailable."""
import math
import hashlib
import json
import mimetypes
import os
import subprocess
import time
from tempfile import TemporaryDirectory
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import ffmpeg
import httpx

from app.models.transcriber_model import TranscriptResult, TranscriptSegment
from app.transcriber.base import Transcriber
from app.services.processing_progress import report
from app.utils.logger import get_logger

logger = get_logger(__name__)


def _service_interrupted(exc: httpx.HTTPError) -> bool:
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code in (502, 503)
    return isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout,
                            httpx.ReadError, httpx.RemoteProtocolError))


def _speaker_labels(segments, turns, duration):
    validated = []
    last_end = 0.0
    for turn in turns:
        start, end = float(turn["start"]), float(turn["end"])
        speaker = turn["speaker"]
        if not last_end <= start < end <= duration + 0.25 or not (
            isinstance(speaker, str) and speaker.startswith("S") and speaker[1:].isascii()
            and speaker[1:].isdigit() and len(speaker) <= 4
        ):
            raise ValueError("Invalid speaker turn")
        validated.append((start, end, speaker))
        last_end = end

    labels = []
    cursor = 0
    for segment in segments:
        while cursor < len(validated) and validated[cursor][1] <= segment.start:
            cursor += 1
        overlap = {}
        for index in range(cursor, len(validated)):
            start, end, speaker = validated[index]
            if start >= segment.end:
                break
            seconds = min(end, segment.end) - max(start, segment.start)
            if seconds > 0:
                overlap[speaker] = overlap.get(speaker, 0) + seconds
        best = max(overlap, key=overlap.get, default=None)
        labels.append(best if best and overlap[best] >= 0.65 * (segment.end - segment.start) else None)
    return labels


class RemoteASRTranscriber(Transcriber):
    def __init__(self, url=None, timeout=None, trust_env=None, cache_dir=None, remote_config=None):
        from app.services.transcriber_config_manager import TranscriberConfigManager
        config = dict(remote_config) if remote_config is not None else TranscriberConfigManager.remote_defaults()
        self.cache_dir = Path(cache_dir) if cache_dir else None
        self.url = url or config["url"]
        if not self.url.startswith(("https://", "http://")):
            raise ValueError("请先在设置 → 语音转写中填写服务地址")
        self.timeout = float(timeout or config["timeout"])
        self.timestamps = config["timestamps"]
        self.language = config["language"].strip()
        self.trust_env = config["trust_env"] if trust_env is None else trust_env
        self.api_key = config["api_key"]
        self.protocol = config["protocol"]
        self.model = config["model"]
        self.diarization = config["diarization"] and self.protocol == "custom"
        self.max_upload_bytes = config["max_upload_bytes"]
        self.chunk_seconds = config["chunk_seconds"]

    @staticmethod
    def parse_response(data, duration=None):
        if not isinstance(data, dict):
            raise ValueError("ASR response must be a JSON object")
        text = data.get("text") or data.get("full_text") or ""
        segments = []
        # A server can preserve recognition while explicitly rejecting alignment.
        # Never trust or expose any segment returned with that rejection.
        for item in (data.get("segments") or []) if data.get("timestamps_available") is not False else []:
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

    def _upload(self, audio):
        headers = {}
        if self.api_key:
            headers["Authorization"] = "Bearer " + self.api_key
        fields = {"timestamps": str(self.timestamps).lower(), "normalize_numbers": "false"}
        if self.protocol == "openai":
            fields = {"model": self.model, "response_format": "verbose_json" if self.timestamps else "json"}
            if self.timestamps:
                fields["timestamp_granularities[]"] = "segment"
        elif self.model:
            fields["model"] = self.model
        if self.language:
            fields["language"] = self.language
        with httpx.Client(trust_env=self.trust_env,
                          timeout=httpx.Timeout(self.timeout, connect=30)) as client, audio.open("rb") as handle:
            response = client.post(self.url, headers=headers, data=fields,
                                  files={"file": (audio.name, handle, mimetypes.guess_type(audio.name)[0] or "application/octet-stream")})
            response.raise_for_status()
            return response.json()

    def _upload_part(self, audio, offset, length, completed, duration):
        if urlsplit(self.url).path.rstrip("/") != "/v1/audio/transcriptions/temp":
            return self._upload(audio)

        # The temp endpoint does not create recordings. Give a restarting
        # service time to load its models, but don't replay a read timeout.
        for retry, delay in enumerate((3, 8, 15, None), start=1):
            try:
                return self._upload(audio)
            except httpx.HTTPError as exc:
                if delay is None or not _service_interrupted(exc):
                    raise
                reason = (f"HTTP {exc.response.status_code}" if isinstance(exc, httpx.HTTPStatusError)
                          else type(exc).__name__)
                report("retrying_asr", completed_seconds=completed, total_seconds=duration,
                       percent=round(100 * completed / duration, 1),
                       offset_seconds=offset, chunk_seconds=length, retry=retry,
                       retry_delay=delay, reason=reason,
                       message=f"语音服务暂时不可用，{delay} 秒后重试当前分段（{retry}/3）")
                time.sleep(delay)
                report("transcribing", completed_seconds=completed, total_seconds=duration,
                       percent=round(100 * completed / duration, 1), message="正在重新识别当前分段")

    @staticmethod
    def _audio_part(source, target, offset, duration):
        encoded = subprocess.run(
            ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-ss", str(offset),
             "-i", str(source), "-t", str(duration), "-vn", "-ac", "1", "-ar", "16000",
             "-c:a", "libmp3lame", "-b:a", "64k", "-y", str(target)],
            capture_output=True, timeout=600,
        )
        if encoded.returncode or not target.is_file() or not target.stat().st_size:
            raise ValueError("无法准备分段音频，请检查本地 FFmpeg")
        return target

    def _label_speakers(self, audio, segments, duration, folder, num_speakers):
        if not self.diarization or not segments or duration > 3600:
            return
        base = urlsplit(self.url)
        endpoint = urlunsplit((base.scheme, base.netloc, "/v1/audio/diarizations", "", ""))
        report("diarizing", message="正在区分发言者")
        headers = {}
        if token := self.api_key:
            headers["Authorization"] = "Bearer " + token
        try:
            encoded = self._audio_part(audio, folder / "speakers.mp3", 0, duration)
            with encoded.open("rb") as handle:
                response = httpx.post(
                    endpoint, headers=headers, files={"file": (encoded.name, handle, "audio/mpeg")},
                    data={"num_speakers": str(num_speakers)} if num_speakers is not None else None,
                    trust_env=self.trust_env, timeout=httpx.Timeout(180, connect=10),
                )
                response.raise_for_status()
            turns = response.json()["segments"]
            if not isinstance(turns, list):
                raise ValueError("Invalid speaker turns")
            labels = _speaker_labels(segments, turns, duration)
        except (httpx.HTTPError, ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
            logger.warning("Speaker analysis unavailable (%s); keeping the transcript", type(exc).__name__)
            report("transcribing", message="说话人分析暂不可用，已保留逐字稿")
            return
        for segment, speaker in zip(segments, labels):
            segment.speaker = speaker

    def transcript(self, file_path, *, cache_dir=None, num_speakers=None):
        audio = Path(file_path)
        duration = float(ffmpeg.probe(str(audio))["format"]["duration"])
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError("Audio duration must be positive and finite")
        max_bytes = max(128 * 1024, int(self.max_upload_bytes))
        chunk_seconds = max(30.0, float(self.chunk_seconds))
        cache_root = None
        cache_dir = Path(cache_dir) if cache_dir else self.cache_dir
        if cache_dir:
            digest = hashlib.sha256()
            with audio.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
            digest.update(f"{self.url}|{self.protocol}|{self.model}|{self.timestamps}|{self.language}|normalize_numbers=false".encode())
            cache_root = cache_dir / digest.hexdigest()
            cache_root.mkdir(parents=True, exist_ok=True)
        results = []
        completed_seconds = 0.0
        with TemporaryDirectory(prefix="guangji-asr-") as temporary:
            folder = Path(temporary)

            def recognize(offset, length, use_original=False):
                nonlocal completed_seconds
                report("transcribing", completed_seconds=completed_seconds, total_seconds=duration,
                       percent=round(100 * completed_seconds / duration, 1), message="正在识别音频")
                cache_path = cache_root / f"{offset:.6f}-{length:.6f}.json" if cache_root else None
                cached_data = None
                if cache_path and cache_path.is_file():
                    try:
                        cached_data = json.loads(cache_path.read_text(encoding="utf-8"))
                        self.parse_response(cached_data, duration=length)
                    except (ValueError, TypeError, KeyError):
                        cached_data = None
                part = audio if use_original or cached_data is not None else self._audio_part(audio, folder / f"{offset:.6f}-{length:.6f}.mp3", offset, length)
                # Keep every encoded request below the configured upload budget.
                if cached_data is None and part.stat().st_size > max_bytes and length > 30:
                    recognize(offset, length / 2)
                    recognize(offset + length / 2, length / 2)
                    return
                try:
                    data = (cached_data if cached_data is not None else
                            self._upload_part(part, offset, length, completed_seconds, duration))
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code != 413:
                        start = f"{int(offset) // 60}:{int(offset) % 60:02}"
                        end = f"{int(offset + length) // 60}:{int(offset + length) % 60:02}"
                        report("asr_failed", percent=round(100 * completed_seconds / duration, 1),
                               completed_seconds=completed_seconds, total_seconds=duration,
                               offset_seconds=offset, chunk_seconds=length, reason=f"HTTP {exc.response.status_code}",
                               message=f"ASR 服务处理 {start}–{end} 音频时返回 HTTP {exc.response.status_code}")
                        saved = "已完成的分段已保留，可稍后重试。" if cache_root else "可稍后重试。"
                        raise ValueError(f"ASR 服务处理 {start}–{end} 音频失败（HTTP {exc.response.status_code}）。{saved}") from exc
                    # An explicit 413 rejected the body before inference, so a
                    # smaller request is safe.
                    if length <= 30:
                        raise ValueError("ASR 服务拒绝了最小音频分段（413），请检查服务端上传大小限制") from exc
                    report("preparing_audio", message="上传体积受限，正在缩小音频分段")
                    recognize(offset, length / 2)
                    recognize(offset + length / 2, length / 2)
                    return
                except httpx.TransportError as exc:
                    report("asr_failed", percent=round(100 * completed_seconds / duration, 1),
                           completed_seconds=completed_seconds, total_seconds=duration,
                           offset_seconds=offset, chunk_seconds=length, reason=type(exc).__name__,
                           message="当前音频分段与语音服务的连接中断或超时")
                    raise
                result = self.parse_response(data, duration=length)
                warning = data.get("timestamp_error")
                explicit_alignment_failure = (data.get("timestamps_available") is False
                                              and isinstance(warning, dict)
                                              and warning.get("code") == "alignment_failed")
                if self.timestamps and not result.raw["_guangji"]["timestamps_available"] and not explicit_alignment_failure:
                    raise ValueError("ASR did not return the requested timestamps")
                if cache_path and cached_data is None:
                    temporary_cache = cache_path.with_suffix(".tmp")
                    temporary_cache.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                    temporary_cache.replace(cache_path)
                for segment in result.segments:
                    segment.start += offset
                    segment.end += offset
                results.append(result)
                completed_seconds += length
                report("transcribing", completed_seconds=completed_seconds, total_seconds=duration,
                       percent=round(100 * completed_seconds / duration, 1), message="已恢复已完成的音频分段" if cached_data is not None else "音频分段识别完成")

            if audio.stat().st_size <= max_bytes and duration <= chunk_seconds:
                recognize(0, duration, use_original=True)
            else:
                offset = 0.0
                while offset < duration:
                    length = min(chunk_seconds, duration - offset)
                    report("preparing_audio", message="正在准备压缩音频分段")
                    recognize(offset, length)
                    offset += length
            trusted = all(result.raw["_guangji"]["timestamps_available"] for result in results)
            segments = [segment for result in results for segment in result.segments]
            if trusted:
                self._label_speakers(audio, segments, duration, folder, num_speakers)
        return TranscriptResult(
            language=next((result.language for result in results if result.language), None),
            full_text="\n".join(result.full_text for result in results),
            segments=segments,
            raw={"_guangji": {"source": "remote-asr", "timestamps_available": trusted,
                              "normalize_numbers": False, "chunks": len(results),
                              "alignment_failed": self.timestamps and not trusted}},
        )
