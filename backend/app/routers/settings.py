"""Settings surface for the library product.

Everything here is written for the new UI and follows one rule: secrets go in,
never out. Provider keys and platform cookies are reported as ``configured``
booleans, never as values, so the settings page can be rendered without
handing credentials back to the browser.
"""

from __future__ import annotations

import json
import platform

from fastapi import APIRouter, BackgroundTasks, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db.engine import get_db
from app.db.model_dao import get_models_by_provider, insert_model
from app.db.models.models import Model
from app.db.models.providers import Provider
from app.services import library_service as lib
from app.services.cookie_manager import CookieConfigManager
from app.services.transcriber_config_manager import TranscriberConfigManager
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
    name: str = Field(min_length=1, max_length=80)
    type: str = Field(default="openai", max_length=32)
    base_url: str = Field(min_length=1, max_length=400)
    api_key: str = Field(default="", max_length=400)
    model_name: str = Field(default="", max_length=120)


class CookieRequest(BaseModel):
    cookie: str = Field(default="", max_length=200_000)


class ProviderUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    base_url: str | None = None
    api_key: str | None = None
    enabled: bool | None = None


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

    provider_id = body.name.strip().lower().replace(" ", "-")[:40]
    existing = db.query(Provider).filter(Provider.id == provider_id).first()
    if existing is None:
        provider = Provider(
            id=provider_id,
            name=body.name.strip(),
            logo=body.name.strip()[:2],
            type=body.type,
            api_key=body.api_key.strip(),
            base_url=body.base_url.strip(),
            enabled=1,
        )
        db.add(provider)
    else:
        existing.name = body.name.strip()
        existing.type = body.type
        existing.api_key = body.api_key.strip() or existing.api_key
        existing.base_url = body.base_url.strip()
        provider_id = existing.id

    if body.model_name.strip():
        names = _provider_models(db, provider_id)
        if body.model_name.strip() not in names:
            db.add(Model(provider_id=provider_id, model_name=body.model_name.strip()))
    db.commit()

    return R.success(data={
        "id": provider_id,
        "name": body.name.strip(),
        "configured": bool(body.api_key.strip()),
        "models": _provider_models(db, provider_id),
    }, msg="提供商已保存")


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
        if not body.base_url.startswith(("http://", "https://")):
            return JSONResponse(status_code=400, content={"code": "invalid_base_url", "msg": "Base URL 需要是 http(s) 地址", "data": None})
        provider.base_url = body.base_url.strip()
    # An empty api_key means "leave unchanged": the value is never echoed back,
    # so the client cannot round-trip it.
    if body.api_key and body.api_key.strip():
        provider.api_key = body.api_key.strip()
    if body.enabled is not None:
        provider.enabled = 1 if body.enabled else 0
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

class TranscriberRequest(BaseModel):
    transcriber_type: str = Field(min_length=1, max_length=40)
    whisper_model_size: str | None = Field(default=None, max_length=40)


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
    manager.update_config(transcriber_type=body.transcriber_type, whisper_model_size=size)
    updated = manager.get_config()
    return R.success(data={
        "type": updated.get("transcriber_type"),
        "whisper_model_size": updated.get("whisper_model_size"),
    }, msg="转写配置已保存")


@router.post("/settings/providers/{provider_id}/test")
def test_provider(provider_id: str, db: Session = Depends(get_db)):
    from app.gpt.gpt_factory import GPTFactory
    from app.models.model_config import ModelConfig

    provider = db.query(Provider).filter(Provider.id == provider_id).first()
    if provider is None:
        return JSONResponse(status_code=404, content={"code": "provider_not_found", "msg": "提供商不存在", "data": None})
    models = _provider_models(db, provider_id)
    if not models:
        return JSONResponse(status_code=400, content={"code": "model_missing", "msg": "这个提供商还没有模型", "data": None})
    try:
        config = ModelConfig(
            api_key=provider.api_key, base_url=provider.base_url,
            model_name=models[0], provider=provider.type, name=provider.name,
        )
        GPTFactory().from_config(config).list_models()
    except Exception as exc:  # noqa: BLE001 - the failure itself is the answer
        return JSONResponse(status_code=400, content={"code": "provider_unreachable", "msg": f"连通性测试失败：{exc}", "data": None})
    return R.success(msg="连通性正常")


@router.delete("/settings/providers/{provider_id}")
def delete_provider(provider_id: str, db: Session = Depends(get_db)):
    provider = db.query(Provider).filter(Provider.id == provider_id).first()
    if provider is None:
        return JSONResponse(status_code=404, content={"code": "provider_not_found", "msg": "提供商不存在", "data": None})
    db.query(Model).filter(Model.provider_id == provider_id).delete()
    db.delete(provider)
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
