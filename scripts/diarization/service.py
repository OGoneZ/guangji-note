"""GPU speaker embedding service for the ASR host.

Run with the host ASR virtualenv and one Uvicorn worker. Audio decoding is
handled by FFmpeg so the service needs only torchaudio's Python fbank code.
"""
import math
import os
from pathlib import Path
import subprocess
import sys
import sysconfig
from tempfile import TemporaryDirectory
from threading import Lock
import types

import numpy as np
import torch
from fastapi import FastAPI, Form, HTTPException, UploadFile
from sklearn.cluster import AgglomerativeClustering
from sklearn.preprocessing import normalize

RATE = 16_000
WINDOW = RATE * 2
HOP = RATE
MAX_SECONDS = 3600
MAX_UPLOAD = 128 * 1024**2
LOCK = Lock()
MODEL = None
NEMOTRON_MODEL_DIR = os.getenv("NEMOTRON_MODEL_DIR")
NEMOTRON = None
app = FastAPI()


def load_components():
    # The ASR host's torchaudio native extension targets a different CUDA
    # version. CAMP++ forward and the Python fbank need no native audio I/O.
    site = Path(sysconfig.get_path("purelib"))
    packages = ("funasr", "funasr.models", "funasr.models.campplus",
                "funasr.models.transformer", "torchaudio", "torchaudio.compliance")
    for name in packages:
        module = types.ModuleType(name)
        module.__path__ = [str(site.joinpath(*name.split(".")))]
        sys.modules[name] = module
    loader = types.ModuleType("funasr.utils.load_utils")

    def reject_native_io(*args, **kwargs):
        raise RuntimeError("CAMP++ input must already be decoded")

    loader.load_audio_text_image_video = reject_native_io
    sys.modules[loader.__name__] = loader
    from funasr.models.campplus.model import CAMPPlus
    from funasr.models.campplus.utils import extract_feature

    torch.set_num_threads(4)
    model = CAMPPlus().eval()
    model.load_state_dict(torch.load(os.environ["CAMPPLUS_WEIGHTS"], map_location="cpu", weights_only=True))
    return model.cuda(), extract_feature


def voiced_windows(audio):
    # Exclude quiet windows, and keep windows on the full audio timeline.
    if audio.size < RATE // 2:
        return []
    floor = max(0.001, float(np.quantile(np.abs(audio[::8]), 0.95)) * 0.07)
    windows = []
    for start in range(0, audio.size, HOP):
        samples = audio[start:start + WINDOW]
        if samples.size < RATE // 2:
            break
        frames = samples[:samples.size // 320 * 320].reshape(-1, 320)
        active = np.sqrt(np.mean(frames**2, axis=1)) >= floor
        if active.mean() < 0.35:
            continue
        first, last = np.flatnonzero(active)[[0, -1]]
        left, right = start + first * 320, start + (last + 1) * 320
        windows.append((left, right, torch.from_numpy(audio[left:right])))
    return windows


def diarize(audio, num_speakers):
    global MODEL
    windows = voiced_windows(audio)
    if not windows:
        return []
    if num_speakers and num_speakers > len(windows):
        return []
    if not LOCK.acquire(blocking=False):
        raise HTTPException(503, "Speaker analysis is busy")
    try:
        if MODEL is None:
            MODEL = load_components()
        model, extract = MODEL
        vectors = []
        with torch.inference_mode():
            for start in range(0, len(windows), 8):
                # CAMP++ pools along time, so group exact lengths to avoid
                # treating zero padding as speech.
                grouped = {}
                for index, (_, _, samples) in enumerate(windows[start:start + 8]):
                    grouped.setdefault(len(samples), []).append((index, samples))
                batch = [None] * sum(map(len, grouped.values()))
                for group in grouped.values():
                    features, _, _ = extract([samples for _, samples in group])
                    for (index, _), vector in zip(group, model(features.cuda()).cpu().numpy()):
                        batch[index] = vector
                vectors.extend(batch)
    finally:
        LOCK.release()

    if len(vectors) == 1 or num_speakers == 1:
        labels = np.zeros(len(vectors), dtype=int)
    elif num_speakers:
        labels = AgglomerativeClustering(n_clusters=num_speakers, linkage="ward").fit_predict(
            normalize(vectors)
        )
    else:
        labels = AgglomerativeClustering(
            n_clusters=None, metric="cosine", linkage="average", distance_threshold=0.52,
        ).fit_predict(vectors)

    # Assign each non-overlapping cell by the nearest window centre and retain
    # gaps without speech. Labels are numbered by first appearance.
    centres = [(left + right) / 2 for left, right, _ in windows]
    counts = np.bincount(labels)
    names = {}
    turns = []
    for index, ((left, right, _), label) in enumerate(zip(windows, labels)):
        if num_speakers is None and len(vectors) >= 8 and counts[label] < max(3, math.ceil(len(vectors) * 0.02)):
            continue
        if index:
            left = max(left, (centres[index - 1] + centres[index]) / 2)
        if index + 1 < len(windows):
            right = min(right, (centres[index] + centres[index + 1]) / 2)
        if left >= right:
            continue
        speaker = names.setdefault(int(label), f"S{len(names) + 1}")
        start, end = round(left / RATE, 3), round(right / RATE, 3)
        if turns and turns[-1]["speaker"] == speaker and math.isclose(turns[-1]["end"], start):
            turns[-1]["end"] = end
        else:
            turns.append({"start": start, "end": end, "speaker": speaker})
    return turns


def nemotron_turns(audio):
    global NEMOTRON
    if audio.size < RATE // 2:
        return []
    if not LOCK.acquire(blocking=False):
        raise HTTPException(503, "Speaker analysis is busy")
    try:
        if NEMOTRON is None:
            from nemotron import Nemotron

            NEMOTRON = Nemotron(Path(NEMOTRON_MODEL_DIR))
        return NEMOTRON.turns(audio)
    finally:
        LOCK.release()


@app.get("/health")
def health():
    return {"cuda": torch.cuda.is_available(),
            "engine": "nemotron-3" if NEMOTRON_MODEL_DIR else "campplus"}


@app.post("/v1/audio/diarizations")
def analyze(file: UploadFile, num_speakers: int | None = Form(default=None, ge=1, le=12)):
    if NEMOTRON_MODEL_DIR and num_speakers is not None:
        raise HTTPException(422, "This model estimates the number of speakers")
    with TemporaryDirectory(prefix="speaker-audio-") as temporary:
        source = Path(temporary) / "input"
        with source.open("wb") as output:
            while chunk := file.file.read(1024 * 1024):
                if output.tell() + len(chunk) > MAX_UPLOAD:
                    raise HTTPException(413, "Audio upload too large")
                output.write(chunk)
        decoded = subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-i", str(source), "-vn",
             "-t", str(MAX_SECONDS + 1), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
            capture_output=True, timeout=120,
        )
        if decoded.returncode or not decoded.stdout:
            raise HTTPException(422, "Invalid audio")
        audio = np.frombuffer(decoded.stdout, dtype="<f4").copy()
        if audio.size > RATE * MAX_SECONDS:
            raise HTTPException(413, "Audio exceeds one hour")
        if not np.isfinite(audio).all():
            raise HTTPException(422, "Invalid audio samples")
    if NEMOTRON_MODEL_DIR:
        return {"segments": nemotron_turns(audio), "engine": "nemotron-3"}
    return {"segments": diarize(audio, num_speakers), "engine": "campplus"}
