"""Mount this router on the ASR API to reuse its access policy."""
import logging
import os

import httpx
from fastapi import APIRouter, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

router = APIRouter()
logger = logging.getLogger(__name__)
CAMPPLUS_URL = "http://127.0.0.1:19998/v1/audio/diarizations"


@router.post("/v1/audio/diarizations")
def diarize(file: UploadFile, num_speakers: int | None = Form(default=None, ge=1, le=12)):
    if file.size is not None and file.size > 128 * 1024**2:
        raise HTTPException(413, "Audio upload too large")
    urls = [CAMPPLUS_URL]
    if num_speakers is None and (primary := os.getenv("NEMOTRON_DIARIZATION_URL")):
        urls.insert(0, primary)
    for url in urls:
        try:
            file.file.seek(0)
            response = httpx.post(
                url, files={"file": ("audio", file.file, "application/octet-stream")},
                data={"num_speakers": str(num_speakers)} if num_speakers else None,
                timeout=httpx.Timeout(75, connect=2), trust_env=False,
            )
            if response.status_code < 500:
                return JSONResponse(response.json(), status_code=response.status_code)
            logger.warning("Diarization engine returned HTTP %s", response.status_code)
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning("Diarization engine unavailable (%s)", type(exc).__name__)
    raise HTTPException(503, "Speaker analysis unavailable")
