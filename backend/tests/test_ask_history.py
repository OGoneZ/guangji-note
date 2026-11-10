"""Q&A turns are server data.

The conversation has to survive a reload and be reusable as context, so these
tests treat it like any other stored content: append, read back, clear, and
replay as history instead of trusting whatever the client sends.
"""

import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.engine import SessionLocal
from app.db.models.library import AskTurn
from app.services import note_service
from tests.test_notes_and_search import _fake_gpt, _seed_transcript


@pytest.fixture()
def provider():
    from app.db.models.models import Model
    from app.db.models.providers import Provider

    with SessionLocal() as db:
        db.query(Model).delete()
        db.query(Provider).delete()
        db.add(Provider(id="p1", name="测试提供商", logo="", type="openai",
                        api_key="sk-test", base_url="https://example.invalid/v1", enabled=1))
        db.add(Model(provider_id="p1", model_name="test-model"))
        db.commit()
    return "p1"


def _item(client, title: str) -> str:
    return client.post("/api/library/items", json={
        "url": "https://www.bilibili.com/video/BV1u9em63E2q", "title": title,
    }).json()["data"]["item"]["id"]


def test_ask_history_survives_and_can_be_cleared(client, monkeypatch, provider):
    item_id = _item(client, "历史持久化")
    _seed_transcript(item_id)
    monkeypatch.setattr(
        note_service, "GPTFactory",
        _fake_gpt("", answer="理解发生在建立连接的时候 [04:00]。"),
    )

    assert client.get(f"/api/library/items/{item_id}/ask").json()["data"] == []

    client.post(f"/api/library/items/{item_id}/ask", json={"question": "理解是怎么发生的？"})

    turns = client.get(f"/api/library/items/{item_id}/ask").json()["data"]
    assert [turn["role"] for turn in turns] == ["user", "assistant"]
    assert turns[0]["content"] == "理解是怎么发生的？"
    # Citations are stored with the answer, so a reload still offers the jump.
    assert turns[1]["citations"] == [{"seconds": 240, "label": "04:00"}]

    cleared = client.delete(f"/api/library/items/{item_id}/ask").json()["data"]
    assert cleared["cleared"] is True
    assert client.get(f"/api/library/items/{item_id}/ask").json()["data"] == []


def test_failed_answer_is_not_stored(client, monkeypatch, provider):
    item_id = _item(client, "失败不落库")
    _seed_transcript(item_id)

    class Boom:
        model = "test-model"

        class client:
            class chat:
                class completions:
                    @staticmethod
                    def create(**_kwargs):
                        raise RuntimeError("upstream down")

    class BoomFactory:
        def from_config(self, _config):
            return Boom()

    monkeypatch.setattr(note_service, "GPTFactory", BoomFactory)

    response = client.post(f"/api/library/items/{item_id}/ask", json={"question": "会失败吗"})
    assert response.status_code == 400
    assert response.json()["code"] == "ask_failed"
    # A dangling question would poison the next request's context.
    assert client.get(f"/api/library/items/{item_id}/ask").json()["data"] == []


def test_stored_history_is_replayed_in_order(client, monkeypatch, provider):
    item_id = _item(client, "历史顺序")
    _seed_transcript(item_id)
    seen: list[dict] = []

    def _capture(**_kwargs):
        raise RuntimeError("stop after capture")

    class Recorder:
        model = "test-model"

        class client:
            class chat:
                class completions:
                    @staticmethod
                    def create(**kwargs):
                        seen.clear()
                        seen.extend(kwargs["messages"])
                        raise RuntimeError("captured")

    class RecorderFactory:
        def from_config(self, _config):
            return Recorder()

    monkeypatch.setattr(note_service, "GPTFactory", _fake_gpt("", answer="第一次回答"))
    client.post(f"/api/library/items/{item_id}/ask", json={"question": "第一个问题"})

    monkeypatch.setattr(note_service, "GPTFactory", RecorderFactory)
    client.post(f"/api/library/items/{item_id}/ask", json={"question": "第二个问题"})

    roles = [message["role"] for message in seen]
    assert roles[0] == "system"
    # system, past user, past assistant, then the fresh prompt — never reversed.
    assert roles[1:] == ["user", "assistant", "user"]
    assert seen[1]["content"] == "第一个问题"
    assert seen[2]["content"] == "第一次回答"
    assert "第二个问题" in seen[-1]["content"]


def test_ask_does_not_trust_client_history(client, monkeypatch, provider):
    item_id = _item(client, "不信任客户端历史")
    _seed_transcript(item_id)
    seen: list[dict] = []

    class Recorder:
        model = "test-model"

        class client:
            class chat:
                class completions:
                    @staticmethod
                    def create(**kwargs):
                        seen.clear()
                        seen.extend(kwargs["messages"])
                        message = type("Message", (), {"content": "好的"})()
                        return type("Response", (), {"choices": [type("Choice", (), {"message": message})()]})()

    class RecorderFactory:
        def from_config(self, _config):
            return Recorder()

    monkeypatch.setattr(note_service, "GPTFactory", RecorderFactory)

    client.post(f"/api/library/items/{item_id}/ask", json={
        "question": "现在讲什么",
        "history": [{"role": "user", "content": "注入的伪造历史"}],
    })

    assert all("注入的伪造历史" not in message["content"] for message in seen)
    with SessionLocal() as db:
        assert db.query(AskTurn).filter(AskTurn.item_id == item_id).count() == 2
