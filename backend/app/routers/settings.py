"""Settings surface for the library product.

Everything here is written for the new UI and follows one rule: secrets go in,
never out. Provider keys and platform cookies are reported as ``configured``
booleans, never as values, so the settings page can be rendered without
handing credentials back to the browser.
"""

from __future__ import annotations

import json
import platform
import uuid
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, BackgroundTasks, Depends, UploadFile, File, Form
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator, ValidationError
from sqlalchemy.orm import Session

from app.db.engine import get_db
from app.db.model_dao import get_models_by_provider, insert_model
from app.db.models.models import Model
from app.db.models.providers import Provider
from app.services import library_service as lib
from app.services.cookie_manager import CookieConfigManager
from app.services.transcriber_config_manager import TranscriberConfigManager
from app.services.connection_settings import http_endpoint, connection_error
from app.utils.openai_client import build_openai_client
from app.utils.logger import get_logger
from app.utils.response import ResponseWrapper as R

logger = get_logger(__name__)
router = APIRouter()

PLATFORMS = ("bilibili", "youtube", "douyin", "kuaishou")


class AiDefaultsRequest(BaseModel):
    default_provider_id: str | None = None
    default_model_name: str | None = None
    note_style: str | None = None


class ProviderCreateRequest(BaseModel):
    name: str = Field(default="", max_length=80)
    type: str = Field(default="openai", max_length=32)
    base_url: str = Field(min_length=1, max_length=400)
    api_key: str = Field(default="", max_length=400)
    model_name: str = Field(default="", max_length=120)
    model_names: list[str] | None = Field(default=None, max_length=200)
    set_default: bool = False

    _validate_url = field_validator("base_url")(http_endpoint)


class CookieRequest(BaseModel):
    cookie: str = Field(default="", max_length=200_000)


class ProviderUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    base_url: str | None = None
    api_key: str | None = None
    enabled: bool | None = None
    model_names: list[str] | None = Field(default=None, max_length=200)
    model_name: str = Field(default="", max_length=120)
    set_default: bool = False


class ModelCreateRequest(BaseModel):
    model_name: str = Field(min_length=1, max_length=120)


class ProxyRequest(BaseModel):
    enabled: bool
    url: str = Field(default="", max_length=400)


class TranscribeDownloadRequest(BaseModel):
    model_size: str = Field(min_length=1, max_length=60)
    transcriber_type: str = Field(default="fast-whisper", max_length=40)


def _provider_model_details(db: Session, provider_id: str) -> list[dict]:
    """Preserve real model IDs and never borrow another provider's models."""
    rows = db.query(Model).order_by(Model.id).all()
    return [
        {"id": row.id, "model_name": row.model_name, "provider_id": str(row.provider_id)}
        for row in rows if str(row.provider_id) == str(provider_id)
    ]


def _provider_models(db: Session, provider_id: str) -> list[str]:
    return [row["model_name"] for row in _provider_model_details(db, provider_id)]


@router.get("/settings/ai")
def get_ai_settings(db: Session = Depends(get_db)):
    providers = []
    for row in db.query(Provider).order_by(Provider.name).all():
        model_details = _provider_model_details(db, row.id)
        providers.append({
            "id": row.id,
            "name": row.name,
            "type": row.type,
            "enabled": bool(row.enabled),
            "logo": row.logo,
            "base_url": row.base_url,
            # Never echo the key: the UI only needs to know whether it is set.
            "configured": bool((row.api_key or "").strip()),
            "models": [model["model_name"] for model in model_details],
            "model_details": model_details,
        })

    preferences = lib.read_preferences(db)
    config = TranscriberConfigManager().get_config()
    return R.success(data={
        "providers": providers,
        "default_provider_id": preferences.get("note_provider_id", ""),
        "default_model_name": preferences.get("note_model_name", ""),
        "note_style": preferences.get("note_style", ""),
        "transcriber": {
            "type": config.get("transcriber_type"),
            "whisper_model_size": config.get("whisper_model_size"),
            "available_types": _available_transcriber_types(),
            "whisper_model_sizes": _whisper_sizes(),
            "mlx_whisper_available": platform.system() == "Darwin",
            "remote": TranscriberConfigManager().public_remote_config(),
        },
        "ready": any(p["enabled"] and p["configured"] and p["models"] for p in providers),
    })


def _whisper_sizes() -> list[str]:
    from app.routers.config import WHISPER_MODEL_SIZES

    return list(WHISPER_MODEL_SIZES)


def _available_transcriber_types() -> list[dict]:
    from app.routers.config import AVAILABLE_TRANSCRIBER_TYPES

    return AVAILABLE_TRANSCRIBER_TYPES


@router.patch("/settings/ai")
def patch_ai_settings(body: AiDefaultsRequest, db: Session = Depends(get_db)):
    patch = {}
    if body.default_provider_id is not None:
        patch["note_provider_id"] = body.default_provider_id
    if body.default_model_name is not None:
        patch["note_model_name"] = body.default_model_name
    if body.note_style is not None:
        patch["note_style"] = body.note_style
    effective = {**lib.read_preferences(db), **patch}
    provider_id = effective.get("note_provider_id", "")
    model_name = effective.get("note_model_name", "")
    if provider_id or model_name:
        candidates = db.query(Provider).filter(Provider.enabled == 1).all()
        if not any((not provider_id or row.id == provider_id) and (row.api_key or "").strip()
                   and _provider_models(db, row.id)
                   and (not model_name or model_name in _provider_models(db, row.id)) for row in candidates):
            return JSONResponse(status_code=400, content={"code": "model_not_configured", "msg": "请选择已启用且配置完整的服务与模型", "data": None})
    data = lib.write_preferences(db, patch)
    db.commit()
    return R.success(data={
        "default_provider_id": data.get("note_provider_id", ""),
        "default_model_name": data.get("note_model_name", ""),
        "note_style": data.get("note_style", ""),
    })


@router.post("/settings/providers")
def create_provider(body: ProviderCreateRequest, db: Session = Depends(get_db)):
    if not body.base_url.startswith(("http://", "https://")):
        return JSONResponse(status_code=400, content={"code": "invalid_base_url", "msg": "Base URL 需要是 http(s) 地址", "data": None})

    provider_id = str(uuid.uuid4())
    name = body.name.strip() or urlsplit(body.base_url).hostname
    provider = Provider(id=provider_id, name=name, logo="", type="custom",
                        api_key=body.api_key.strip(), base_url=body.base_url, enabled=1)
    db.add(provider)
    error = _save_models_and_default(db, provider, body.model_names, body.model_name, body.set_default)
    if error is not None:
        db.rollback()
        return error
    db.commit()
    return R.success(data={"id": provider.id, "name": provider.name,
                           "configured": bool(provider.api_key), "models": _provider_models(db, provider.id)},
                     msg="模型服务已保存")


def _save_models_and_default(db, provider, model_names, model_name, set_default):
    names = list(dict.fromkeys(name.strip() for name in model_names if name.strip())) if model_names is not None else _provider_models(db, provider.id)
    if model_name.strip() and model_name.strip() not in names:
        names.append(model_name.strip())
    if any(len(name) > 120 for name in names):
        return JSONResponse(status_code=400, content={"code": "invalid_model", "msg": "模型名称不能超过 120 个字符", "data": None})
    if set_default and (not names or not provider.api_key or not provider.enabled):
        return JSONResponse(status_code=400, content={"code": "configuration_incomplete", "msg": "请填写密钥、选择模型并启用服务", "data": None})
    for row in db.query(Model).all():
        if str(row.provider_id) == str(provider.id) and row.model_name not in names:
            db.delete(row)
    existing = _provider_models(db, provider.id)
    for name in names:
        if name not in existing:
            db.add(Model(provider_id=provider.id, model_name=name))
    prefs = lib.read_preferences(db)
    if set_default:
        lib.write_preferences(db, {"note_provider_id": provider.id, "note_model_name": model_name.strip() or names[0]})
    elif prefs.get("note_provider_id") == provider.id and (not provider.enabled or prefs.get("note_model_name") not in names):
        lib.write_preferences(db, {"note_provider_id": "", "note_model_name": ""})
    return None


@router.get("/settings/platforms")
def get_platforms():
    manager = CookieConfigManager()
    return R.success(data=[
        {"platform": name, "configured": bool((manager.get(name) or "").strip())}
        for name in PLATFORMS
    ])


@router.put("/settings/platforms/{platform}")
def set_platform_cookie(platform: str, body: CookieRequest):
    if platform not in PLATFORMS:
        return JSONResponse(status_code=404, content={"code": "platform_unsupported", "msg": "不支持的平台", "data": None})
    if not body.cookie.strip():
        return JSONResponse(status_code=400, content={"code": "cookie_empty", "msg": "Cookie 不能为空", "data": None})
    CookieConfigManager().set(platform, body.cookie.strip())
    return R.success(data={"platform": platform, "configured": True}, msg="Cookie 已保存")


@router.delete("/settings/platforms/{platform}")
def clear_platform_cookie(platform: str):
    if platform not in PLATFORMS:
        return JSONResponse(status_code=404, content={"code": "platform_unsupported", "msg": "不支持的平台", "data": None})
    CookieConfigManager().set(platform, "")
    return R.success(data={"platform": platform, "configured": False}, msg="Cookie 已清除")


@router.patch("/settings/providers/{provider_id}")
def update_provider_settings(provider_id: str, body: ProviderUpdateRequest, db: Session = Depends(get_db)):
    provider = db.query(Provider).filter(Provider.id == provider_id).first()
    if provider is None:
        return JSONResponse(status_code=404, content={"code": "provider_not_found", "msg": "提供商不存在", "data": None})
    if body.name is not None:
        if not body.name.strip():
            return JSONResponse(status_code=400, content={"code": "provider_name_empty", "msg": "提供商名称不能为空", "data": None})
        provider.name = body.name.strip()
    if body.base_url is not None:
        try:
            provider.base_url = http_endpoint(body.base_url)
        except ValueError as exc:
            return JSONResponse(status_code=400, content={"code": "invalid_base_url", "msg": str(exc), "data": None})
    # An empty api_key means "leave unchanged": the value is never echoed back,
    # so the client cannot round-trip it.
    if body.api_key and body.api_key.strip():
        provider.api_key = body.api_key.strip()
    if body.enabled is not None:
        provider.enabled = 1 if body.enabled else 0
    error = _save_models_and_default(db, provider, body.model_names, body.model_name, body.set_default)
    if error is not None:
        db.rollback()
        return error
    db.commit()
    return R.success(data={
        "id": provider.id,
        "name": provider.name,
        "configured": bool((provider.api_key or "").strip()),
        "models": _provider_models(db, provider.id),
    }, msg="提供商已更新")


@router.post("/settings/providers/{provider_id}/models")
def add_provider_model(provider_id: str, body: ModelCreateRequest, db: Session = Depends(get_db)):
    provider = db.query(Provider).filter(Provider.id == provider_id).first()
    if provider is None:
        return JSONResponse(status_code=404, content={"code": "provider_not_found", "msg": "提供商不存在", "data": None})
    name = body.model_name.strip()
    if not name:
        return JSONResponse(status_code=400, content={"code": "model_missing", "msg": "请输入模型名称", "data": None})
    if name not in _provider_models(db, provider_id):
        db.add(Model(provider_id=provider_id, model_name=name))
        db.commit()
    return R.success(data={"provider_id": provider_id, "models": _provider_models(db, provider_id)}, msg="模型已添加")


@router.get("/settings/proxy")
def get_proxy_settings():
    from app.services.proxy_config_manager import ProxyConfigManager

    manager = ProxyConfigManager()
    config = manager.get_config()
    return R.success(data={"enabled": bool(config.get("enabled")), "url": config.get("url", ""),
                           "effective": manager.get_proxy_url() or ""})


@router.put("/settings/proxy")
def set_proxy_settings(body: ProxyRequest):
    from app.services.proxy_config_manager import ProxyConfigManager

    if body.enabled and not body.url.strip():
        return JSONResponse(status_code=400, content={"code": "proxy_url_required", "msg": "启用代理需要填写地址", "data": None})
    manager = ProxyConfigManager()
    config = manager.update_config(enabled=body.enabled, url=body.url.strip())
    manager.apply_to_env()
    return R.success(data={"enabled": bool(config.get("enabled")), "url": config.get("url", ""),
                           "effective": manager.get_proxy_url() or ""}, msg="代理设置已保存")


@router.get("/settings/transcriber/models")
def transcriber_models():
    from app.routers.config import WHISPER_MODEL_SIZES, _check_whisper_model_exists
    from app.transcriber import model_download_state as dl_state

    rows = []
    for size in WHISPER_MODEL_SIZES:
        try:
            downloaded = _check_whisper_model_exists(size, "whisper")
        except Exception:  # noqa: BLE001 - a missing model is simply "not downloaded"
            downloaded = False
        rows.append(dl_state.status_row(size, downloaded))
    mlx_rows = []
    if platform.system() == "Darwin":
        try:
            from app.routers.config import _check_mlx_whisper_model_exists

            for size in WHISPER_MODEL_SIZES:
                mlx_rows.append(dl_state.status_row(size, _check_mlx_whisper_model_exists(size), key=f"mlx-{size}"))
        except Exception:  # noqa: BLE001
            mlx_rows = []
    return R.success(data={
        "models": rows,
        "whisper": rows,
        "mlx_whisper": mlx_rows,
        "mlx_available": platform.system() == "Darwin",
    })


@router.post("/settings/transcriber/models/download")
def download_transcriber_model(body: TranscribeDownloadRequest, background: BackgroundTasks):
    from app.routers import config as config_router
    from app.routers.config import ModelDownloadRequest

    result = config_router.download_transcriber_model(
        ModelDownloadRequest(model_size=body.model_size, transcriber_type=body.transcriber_type),
        background,
    )
    return result


# --------------------------------------------------------------------------
# runtime status, transcriber and provider lifecycle
# --------------------------------------------------------------------------

class RemoteAsrRequest(BaseModel):
    url: str = Field(default="", max_length=400)
    api_key: str = Field(default="", max_length=400)
    clear_api_key: bool = False
    protocol: Literal["custom", "openai"] = "custom"
    model: str = Field(default="", max_length=120)
    language: str = Field(default="", max_length=40)
    timeout: float = Field(default=1800, ge=5, le=7200)
    timestamps: bool = False
    diarization: bool = False
    trust_env: bool = True
    chunk_seconds: float = Field(default=60, ge=30, le=600)
    max_upload_bytes: int = Field(default=8 * 1024 * 1024, ge=128 * 1024, le=100 * 1024 * 1024)


class TranscriberRequest(BaseModel):
    transcriber_type: Literal["remote-asr", "fast-whisper", "mlx-whisper", "groq", "bcut", "kuaishou"]
    whisper_model_size: str | None = Field(default=None, max_length=40)
    remote: RemoteAsrRequest | None = None


def _remote_draft(body: RemoteAsrRequest, manager):
    config = body.model_dump(exclude={"clear_api_key"})
    config["url"] = http_endpoint(config["url"])
    if body.clear_api_key:
        config["api_key"] = ""
    elif not body.api_key.strip():
        config["api_key"] = manager.remote_config()["api_key"]
    else:
        config["api_key"] = body.api_key.strip()
    if config["protocol"] == "openai" and not config["model"].strip():
        raise ValueError("OpenAI 兼容转写需要填写模型名称")
    if config["protocol"] == "openai":
        config["diarization"] = False
    return config


@router.get("/settings/status")
def runtime_status():
    """Small, honest status payload: what the backend can actually confirm."""
    import os
    import shutil

    config = TranscriberConfigManager().get_config()
    ffmpeg_path = os.getenv("FFMPEG_BIN_PATH") or shutil.which("ffmpeg")
    ffmpeg_ok = bool(ffmpeg_path)
    port = int(os.getenv("BACKEND_PORT", "8483"))
    return R.success(data={
        "health": {"backend": "ok", "ffmpeg": ffmpeg_ok},
        "deploy": {
            "backend": {"status": "ok", "port": port},
            "cuda": {"available": False, "version": None, "gpu_name": None},
            "whisper": {
                "model_size": config.get("whisper_model_size"),
                "transcriber_type": config.get("transcriber_type"),
            },
            "ffmpeg": {"available": ffmpeg_ok},
        },
    })


@router.put("/settings/transcriber")
def set_transcriber(body: TranscriberRequest):
    manager = TranscriberConfigManager()
    current = manager.get_config()
    size = body.whisper_model_size or current.get("whisper_model_size")
    if body.transcriber_type in ("fast-whisper", "mlx-whisper") and size not in _whisper_sizes():
        return JSONResponse(status_code=400, content={"code": "invalid_model", "msg": "请选择支持的本地模型规格", "data": None})
    try:
        remote = _remote_draft(body.remote, manager) if body.remote is not None else None
        if body.transcriber_type == "remote-asr" and remote is None:
            remote = _remote_draft(RemoteAsrRequest(**manager.remote_config()), manager)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"code": "invalid_transcriber", "msg": str(exc), "data": None})
    manager.update_config(transcriber_type=body.transcriber_type, whisper_model_size=size, remote=remote)
    return R.success(data={"type": body.transcriber_type, "whisper_model_size": size,
                           "remote": manager.public_remote_config()}, msg="转写配置已保存，后续任务使用新配置")


class ProviderProbeRequest(BaseModel):
    provider_id: str | None = None
    base_url: str = Field(default="", max_length=400)
    api_key: str = Field(default="", max_length=400)
    model_name: str = Field(default="", max_length=120)


def _probe_client(body, db):
    provider = db.get(Provider, body.provider_id) if body.provider_id else None
    if body.provider_id and provider is None:
        raise ValueError("模型服务不存在，请重新读取设置")
    url = http_endpoint(body.base_url or (provider.base_url if provider else ""))
    key = body.api_key.strip() or (provider.api_key if provider else "")
    if not key:
        raise ValueError("请填写 API Key")
    return build_openai_client(key, url, timeout=20).with_options(max_retries=0)


@router.post("/settings/providers/discover")
def discover_provider(body: ProviderProbeRequest, db: Session = Depends(get_db)):
    try:
        client = _probe_client(body, db)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"code": "invalid_connection", "msg": str(exc), "data": None})
    try:
        with client:
            models = sorted({row.id for row in client.models.list() if row.id})
        return R.success(data={"models": models}, msg="已获取模型列表" if models else "未发现模型，可手动输入模型名称")
    except Exception as exc:
        return JSONResponse(status_code=400, content={"code": "discovery_failed", "msg": connection_error(exc) + "。仍可手动输入模型并测试调用。", "data": None})


@router.post("/settings/providers/test")
def probe_provider(body: ProviderProbeRequest, db: Session = Depends(get_db)):
    if not body.model_name.strip():
        return JSONResponse(status_code=400, content={"code": "model_missing", "msg": "请先选择或输入模型名称", "data": None})
    try:
        client = _probe_client(body, db)
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"code": "invalid_connection", "msg": str(exc), "data": None})
    try:
        with client:
            response = client.chat.completions.create(model=body.model_name.strip(), messages=[{"role": "user", "content": "Reply OK"}], max_tokens=16)
            if not response.choices:
                raise ValueError("empty completion")
        return R.success(data={"tested": True, "model": body.model_name.strip()}, msg="模型调用成功")
    except Exception as exc:
        return JSONResponse(status_code=400, content={"code": "model_test_failed", "msg": connection_error(exc), "data": None})


@router.post("/settings/providers/{provider_id}/test")
def test_provider(provider_id: str, db: Session = Depends(get_db)):
    names = _provider_models(db, provider_id)
    return probe_provider(ProviderProbeRequest(provider_id=provider_id, model_name=names[0] if names else ""), db)


@router.post("/settings/transcriber/test")
def test_transcriber(config: str = Form(...), audio: UploadFile = File(...)):
    from tempfile import TemporaryDirectory
    from pathlib import Path
    from app.transcriber.remote_asr import RemoteASRTranscriber
    try:
        body = RemoteAsrRequest.model_validate_json(config)
        remote = _remote_draft(body, TranscriberConfigManager())
    except (ValueError, ValidationError):
        return JSONResponse(status_code=400, content={"code": "invalid_transcriber", "msg": "请检查服务地址、模型名称与高级配置", "data": None})
    data = audio.file.read(5 * 1024 * 1024 + 1)
    if not data or len(data) > 5 * 1024 * 1024:
        return JSONResponse(status_code=400, content={"code": "invalid_audio", "msg": "请选择不超过 5 MB 的短音频", "data": None})
    try:
        remote["timeout"] = min(remote["timeout"], 60)
        with TemporaryDirectory(prefix="guangji-asr-test-") as folder:
            suffix = Path(audio.filename or "test.wav").suffix
            path = Path(folder) / ("sample" + (suffix if suffix in (".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm") else ".wav"))
            path.write_bytes(data)
            transcriber = RemoteASRTranscriber(remote_config=remote)
            result = transcriber.parse_response(transcriber._upload(path))
        return R.success(data={"text": result.full_text, "timestamps_available": result.raw["_guangji"]["timestamps_available"]}, msg="连接与转写测试成功")
    except Exception as exc:
        return JSONResponse(status_code=400, content={"code": "transcriber_test_failed", "msg": connection_error(exc), "data": None})


@router.delete("/settings/providers/{provider_id}")
def delete_provider(provider_id: str, db: Session = Depends(get_db)):
    provider = db.query(Provider).filter(Provider.id == provider_id).first()
    if provider is None:
        return JSONResponse(status_code=404, content={"code": "provider_not_found", "msg": "提供商不存在", "data": None})
    db.query(Model).filter(Model.provider_id == provider_id).delete()
    db.delete(provider)
    if lib.read_preferences(db).get("note_provider_id") == provider_id:
        lib.write_preferences(db, {"note_provider_id": "", "note_model_name": ""})
    db.commit()
    return R.success(msg="提供商已删除")


@router.delete("/settings/models/{model_id}")
def delete_model(model_id: int, db: Session = Depends(get_db)):
    row = db.query(Model).filter(Model.id == model_id).first()
    if row is None:
        return JSONResponse(status_code=404, content={"code": "model_not_found", "msg": "模型不存在", "data": None})
    provider_id = row.provider_id
    name = row.model_name
    db.delete(row)
    db.flush()
    preferences = lib.read_preferences(db)
    if preferences.get("note_model_name") == name:
        default_provider = preferences.get("note_provider_id", "")
        # Explicit defaults are scoped to the provider. Automatic provider
        # selection remains valid if another provider still owns this name.
        if str(default_provider) == str(provider_id) or (
            not default_provider and db.query(Model).filter(Model.model_name == name).first() is None
        ):
            lib.write_preferences(db, {"note_model_name": ""})
    db.commit()
    return R.success(data={"provider_id": str(provider_id), "models": _provider_models(db, str(provider_id))})


@router.get("/sys_check")
def sys_check():
    """Readiness probe used by the web/desktop shell before rendering the app."""
    return R.success()
