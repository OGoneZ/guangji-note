"""Archive job lifecycle and Range media serving.

No network: the downloader is either not reached (already-archived, canceled,
unsupported source) or replaced by a fake that fails the test if called.
"""

from datetime import timedelta
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal  # noqa: E402
from app.db.models.library import Asset, Job, LibraryItem, utcnow  # noqa: E402
from app.services import archive_service, job_service, storage  # noqa: E402


def make_mp4(target: Path, seconds: int = 2) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", f"testsrc=size=160x120:rate=10",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
            "-t", str(seconds),
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
            "-movflags", "+faststart", "-y", str(target),
        ],
        capture_output=True,
    )
    if result.returncode != 0 or not target.is_file():
        pytest.skip(f"ffmpeg 无法生成测试视频: {result.stderr[:200]!r}")
    return target


@pytest.fixture()
def item_id(client):
    created = client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q",
        "title": "归档测试",
    })
    return created.json()["data"]["item"]["id"]


def _seed_existing_archive(item_id: str, seconds: int = 2) -> Path:
    video = storage.item_dir(item_id) / "media" / "video.mp4"
    make_mp4(video, seconds)
    manifest = {
        "item_id": item_id,
        "kind": "video",
        "title": "归档测试",
        "platform": "bilibili",
        "source_url": "https://www.bilibili.com/video/BV1u9em63E2q",
        "archived_at": "2026-11-01T00:00:00+00:00",
        "media": {"duration": float(seconds)},
        "files": {"media/video.mp4": {"bytes": video.stat().st_size, "sha256": archive_service.sha256_of(video)}},
    }
    (storage.item_dir(item_id) / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    return video


def test_unsupported_source_fails_without_touching_collection(client):
    # A bare host is stored as a plain link: nothing to archive, and the job
    # must fail locally without any network access.
    item = client.post("/api/library/items", json={"url": "https://example.com"})
    item_id = item.json()["data"]["item"]["id"]
    assert item.json()["data"]["item"]["kind"] == "link"

    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["archive_status"] == "failed"
    jobs = client.get("/api/library/jobs", params={"item_id": item_id}).json()["data"]
    assert jobs[0]["error_code"] == "source_unsupported"
    # The collection survives a failed archive.
    assert client.get("/api/library/items").json()["data"]["items"][0]["id"] == item_id


def test_existing_archive_is_reused_instead_of_downloaded(client, item_id, monkeypatch):
    _seed_existing_archive(item_id)

    def _explode(*_args, **_kwargs):
        raise AssertionError("已有归档时不应再次下载")

    monkeypatch.setattr(archive_service, "download_media", _explode)

    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["archive_status"] == "ready"
    assets = client.get(f"/api/library/items/{item_id}/assets").json()["data"]
    assert any(asset["kind"] == "video" for asset in assets)


def test_canceled_job_publishes_nothing(client, item_id):
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        record.cancel_requested = True
        db.commit()

    job_service.execute_archive(job["id"])

    detail = client.get(f"/api/library/items/{item_id}").json()["data"]
    assert detail["archive_status"] == "canceled"
    assert not (storage.item_dir(item_id) / "media" / "video.mp4").exists()


def test_worker_reclaims_expired_lease(client, item_id):
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        record.status = "running"
        record.attempts = 1
        record.lease_owner = "dead-worker"
        record.lease_expires_at = utcnow() - timedelta(hours=1)
        db.commit()

    with SessionLocal() as db:
        claimed = job_service._claim(db)
        db.commit()
        assert claimed is not None
        assert claimed.id == job["id"]
        assert claimed.attempts == 2
        assert claimed.lease_owner == job_service.OWNER


def test_retry_refused_after_attempts_exhausted(client, item_id):
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    # Drive the job to a terminal failed state without touching the network.
    with SessionLocal() as db:
        record = db.get(Job, job["id"])
        record.status = "failed"
        record.attempts = record.max_attempts
        db.commit()

    response = client.post(f"/api/library/jobs/{job['id']}/retry")
    assert response.status_code == 409
    assert response.json()["code"] == "attempts_exhausted"


def test_asset_endpoint_supports_range_requests(client, item_id):
    video = _seed_existing_archive(item_id, seconds=2)
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])

    asset_id = next(
        asset["id"]
        for asset in client.get(f"/api/library/items/{item_id}/assets").json()["data"]
        if asset["kind"] == "video"
    )
    size = video.stat().st_size

    full = client.get(f"/api/library/assets/{asset_id}")
    assert full.status_code == 200
    assert full.headers["accept-ranges"] == "bytes"
    assert int(full.headers["content-length"]) == size
    assert full.headers["content-type"] == "video/mp4"

    head = client.head(f"/api/library/assets/{asset_id}")
    assert head.status_code == 200
    assert int(head.headers["content-length"]) == size

    partial = client.get(f"/api/library/assets/{asset_id}", headers={"Range": "bytes=0-99"})
    assert partial.status_code == 206
    assert partial.headers["content-range"] == f"bytes 0-99/{size}"
    assert int(partial.headers["content-length"]) == 100
    assert len(partial.content) == 100

    tail = client.get(f"/api/library/assets/{asset_id}", headers={"Range": "bytes=-50"})
    assert tail.status_code == 206
    assert len(tail.content) == 50

    invalid = client.get(f"/api/library/assets/{asset_id}", headers={"Range": f"bytes={size + 10}-"})
    assert invalid.status_code == 416
    assert invalid.headers["content-range"] == f"bytes */{size}"


def test_missing_file_is_reported_not_faked(client, item_id):
    video = _seed_existing_archive(item_id)
    job = client.post(f"/api/library/items/{item_id}/archive").json()["data"]["job"]
    job_service.execute_archive(job["id"])
    asset_id = next(
        asset["id"]
        for asset in client.get(f"/api/library/items/{item_id}/assets").json()["data"]
        if asset["kind"] == "video"
    )
    video.unlink()

    response = client.get(f"/api/library/assets/{asset_id}")
    assert response.status_code == 404
    assert response.json()["code"] == "asset_missing"


def test_storage_endpoint_reports_archive_root(client):
    data = client.get("/api/library/storage").json()["data"]
    # The absolute path is deliberately not exposed.
    assert "archive_root" not in data
    assert data["archive_label"].endswith(str(storage.archive_root().name))
    assert data["total_bytes"] > 0
    assert data["max_height"] > 0
