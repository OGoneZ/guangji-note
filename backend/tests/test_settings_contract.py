"""Library settings contract used by the browser extension; isolated test DB."""
import pytest

from app.db.engine import SessionLocal
from app.db.models.models import Model
from app.db.models.providers import Provider
from app.routers import settings


@pytest.fixture()
def seeded(client, monkeypatch):
    monkeypatch.setattr(settings, "_available_transcriber_types", lambda: [])
    monkeypatch.setattr(settings, "_whisper_sizes", lambda: [])
    with SessionLocal() as db:
        db.query(Model).delete()
        db.query(Provider).delete()
        db.add_all([
            Provider(id="alpha", name="Alpha", logo="", type="openai", api_key="secret-alpha", base_url="https://example.invalid/v1", enabled=1),
            Provider(id="beta", name="Beta", logo="", type="openai", api_key="secret-beta", base_url="https://example.invalid/v1", enabled=1),
        ])
        row = Model(provider_id="alpha", model_name="gpt-4o")
        db.add(row)
        db.commit()
        model_id = row.id
    yield model_id


def test_models_keep_real_ids_and_provider_ownership(client, seeded):
    response = client.get("/api/settings/ai")
    assert response.status_code == 200
    assert "secret-alpha" not in response.text
    alpha, beta = response.json()["data"]["providers"]
    assert alpha["models"] == ["gpt-4o"]
    assert alpha["model_details"] == [{"id": seeded, "model_name": "gpt-4o", "provider_id": "alpha"}]
    assert beta["models"] == []
    assert beta["model_details"] == []
    client.patch("/api/settings/ai", json={"default_provider_id": "alpha", "default_model_name": "gpt-4o"})
    assert client.delete(f"/api/settings/models/{seeded}").status_code == 200
    updated = client.get("/api/settings/ai").json()["data"]
    assert updated["providers"][0]["models"] == []
    assert updated["default_model_name"] == ""


def test_rename_and_blank_key_preserve_existing_secret(client, seeded):
    for blank in ("", "   "):
        response = client.patch("/api/settings/providers/alpha", json={"name": "New Alpha", "api_key": blank})
        assert response.status_code == 200
        assert response.json()["data"]["name"] == "New Alpha"
        assert response.json()["data"]["configured"] is True
        assert "secret-alpha" not in response.text
        with SessionLocal() as db:
            assert db.get(Provider, "alpha").api_key == "secret-alpha"
    assert client.patch("/api/settings/providers/alpha", json={"name": "   "}).status_code == 400


def test_disabled_provider_is_not_ready_and_same_model_can_belong_to_another_provider(client, seeded):
    client.patch("/api/settings/providers/alpha", json={"enabled": False})
    assert client.get("/api/settings/ai").json()["data"]["ready"] is False
    assert client.post("/api/settings/providers/beta/models", json={"model_name": "gpt-4o"}).status_code == 200
    data = client.get("/api/settings/ai").json()["data"]
    assert data["ready"] is True
    beta = next(row for row in data["providers"] if row["id"] == "beta")
    assert beta["model_details"][0]["id"] != seeded
    assert beta["model_details"][0]["provider_id"] == "beta"


def test_cookie_state_never_echoes_secret_and_clears_explicitly(client, monkeypatch):
    saved = {"bilibili": "session=secret"}

    class FakeCookies:
        def get(self, platform):
            return saved.get(platform)

        def set(self, platform, cookie):
            saved[platform] = cookie

    monkeypatch.setattr(settings, "CookieConfigManager", FakeCookies)
    response = client.get("/api/settings/platforms")
    assert "session=secret" not in response.text
    assert response.json()["data"][0] == {"platform": "bilibili", "configured": True}
    assert client.put("/api/settings/platforms/bilibili", json={"cookie": ""}).status_code == 400
    assert saved["bilibili"] == "session=secret"
    assert client.delete("/api/settings/platforms/bilibili").status_code == 200
    assert saved["bilibili"] == ""
