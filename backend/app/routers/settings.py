"""Settings surface for the library product.

Everything here is written for the new UI and follows one rule: secrets go in,
never out. Provider keys and platform cookies are reported as ``configured``
booleans, never as values, so the settings page can be rendered without
handing credentials back to the browser.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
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


def _provider_models(db: Session, provider_id: str) -> list[str]:
    """Model names for a provider.

    ``models.provider_id`` is an integer in the legacy schema while provider ids
    are strings, so fall back to the whole table rather than reporting "none".
    """
    rows = db.query(Model).order_by(Model.id).all()
    names = [row.model_name for row in rows if str(row.provider_id) == str(provider_id)]
    if not names and rows:
        names = [row.model_name for row in rows]
    return names


@router.get("/settings/ai")
def get_ai_settings(db: Session = Depends(get_db)):
    providers = []
    for row in db.query(Provider).order_by(Provider.name).all():
        providers.append({
            "id": row.id,
            "name": row.name,
            "type": row.type,
            "enabled": bool(row.enabled),
            # Never echo the key: the UI only needs to know whether it is set.
            "configured": bool((row.api_key or "").strip()),
            "models": _provider_models(db, row.id),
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
        },
        "ready": any(p["configured"] and p["models"] for p in providers),
    })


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
