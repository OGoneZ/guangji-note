"""Service configuration flows: isolated config/DB and fake external boundaries."""
import json
from types import SimpleNamespace

import httpx
import pytest

from app.db.engine import SessionLocal
from app.db.models.models import Model
from app.db.models.providers import Provider
from app.routers import settings
from app.services import note_service
from app.services.transcriber_config_manager import TranscriberConfigManager
from app.transcriber.remote_asr import RemoteASRTranscriber


@pytest.fixture()
def configured(client, monkeypatch, tmp_path):
    manager = TranscriberConfigManager(str(tmp_path / 'transcriber.json'))
    monkeypatch.setattr(settings, 'TranscriberConfigManager', lambda: manager)
    monkeypatch.setattr(settings, '_available_transcriber_types', lambda: [])
    monkeypatch.setattr(settings, '_whisper_sizes', lambda: ['tiny', 'base'])
    with SessionLocal() as db:
        db.query(Model).delete()
        db.query(Provider).delete()
        db.commit()
    return manager


def create(client, **patch):
    body = {'base_url': 'https://models.example/v1', 'api_key': 'private-secret', 'model_name': 'chat-one', **patch}
    result = client.post('/api/settings/providers', json=body)
    assert result.status_code == 200, result.text
    return result.json()['data']['id']


def test_same_name_creates_distinct_services_and_keeps_old_credentials(client, configured):
    first = create(client, name='My service', set_default=True)
    second = create(client, name='My service', api_key='second-secret')
    assert first != second
    data = client.get('/api/settings/ai')
    assert 'private-secret' not in data.text and 'second-secret' not in data.text
    assert data.json()['data']['default_provider_id'] == first
    assert client.patch(f'/api/settings/providers/{first}', json={'api_key': '', 'base_url': 'https://new.example/v1', 'model_names': ['chat-two'], 'model_name': 'chat-two', 'set_default': True}).status_code == 200
    with SessionLocal() as db:
        assert db.get(Provider, first).api_key == 'private-secret'
        config, model = note_service.resolve_model(db, None, None)
        assert config.base_url == 'https://new.example/v1' and model == 'chat-two'
    client.delete(f'/api/settings/providers/{first}')
    assert client.get('/api/settings/ai').json()['data']['default_provider_id'] == ''


def test_auto_selection_skips_empty_and_disabled_services_and_never_borrows_models(client, configured):
    empty = create(client, model_name='', name='A empty')
    disabled = create(client, name='B disabled')
    client.patch(f'/api/settings/providers/{disabled}', json={'enabled': False})
    valid = create(client, name='C valid', model_name='only-c')
    with SessionLocal() as db:
        config, model = note_service.resolve_model(db, None, None)
        assert model == 'only-c' and config.name == 'C valid'
        for provider, model in [(empty, None), (disabled, None), (valid, 'chat-one')]:
            with pytest.raises(note_service.NoteError):
                note_service.resolve_model(db, provider, model)


class FakeClient:
    def __init__(self, fail_discovery=False):
        self.fail_discovery = fail_discovery
        self.calls = []
        self.models = SimpleNamespace(list=self.list_models)
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.complete))
    def with_options(self, **kwargs):
        return self
    def __enter__(self):
        return self
    def __exit__(self, *args):
        pass
    def list_models(self):
        if self.fail_discovery:
            raise httpx.HTTPStatusError('private-secret echoed by upstream', request=httpx.Request('GET', 'https://example.invalid'), response=httpx.Response(404))
        return [SimpleNamespace(id='chat-two'), SimpleNamespace(id='chat-one'), SimpleNamespace(id='chat-one')]
    def complete(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(choices=[object()])


@pytest.mark.parametrize('fail_discovery', [False, True])
def test_discovery_is_optional_and_model_test_uses_inference_without_saving(client, configured, monkeypatch, fail_discovery):
    fake = FakeClient(fail_discovery)
    monkeypatch.setattr(settings, 'build_openai_client', lambda *a, **k: fake)
    body = {'base_url': 'https://example.invalid/v1', 'api_key': 'private-secret', 'model_name': 'manual-model'}
    result = client.post('/api/settings/providers/discover', json=body)
    assert result.status_code == (400 if fail_discovery else 200)
    assert 'private-secret' not in result.text
    if not fail_discovery:
        assert result.json()['data']['models'] == ['chat-one', 'chat-two']
    tested = client.post('/api/settings/providers/test', json=body)
    assert tested.status_code == 200
    assert fake.calls[0]['model'] == 'manual-model'
    with SessionLocal() as db:
        assert db.query(Provider).count() == 0


def test_probe_reuses_saved_key_but_tests_draft_endpoint(client, configured, monkeypatch):
    provider_id = create(client)
    seen = []
    monkeypatch.setattr(settings, 'build_openai_client', lambda key, url, **kw: seen.append((key, url)) or FakeClient())
    result = client.post('/api/settings/providers/test', json={'provider_id': provider_id, 'base_url': 'https://new.example/v1/', 'model_name': 'draft-model'})
    assert result.status_code == 200
    assert seen == [('private-secret', 'https://new.example/v1')]
    with SessionLocal() as db:
        assert db.get(Provider, provider_id).base_url == 'https://models.example/v1'


@pytest.mark.parametrize('url', ['https://', 'file:///tmp/asr', 'https://key:secret@example.com/v1', 'https://example.com?key=secret'])
def test_invalid_endpoints_do_not_persist(client, configured, url):
    assert client.post('/api/settings/providers', json={'base_url': url}).status_code == 422
    assert client.put('/api/settings/transcriber', json={'transcriber_type': 'remote-asr', 'remote': {'url': url}}).status_code == 400
    assert not configured.path.exists()


def test_remote_settings_persist_override_env_and_never_echo_keys(client, configured, monkeypatch):
    monkeypatch.setenv('REMOTE_ASR_URL', 'https://env.example/transcribe')
    monkeypatch.setenv('REMOTE_ASR_API_KEY', 'environment-secret')
    assert configured.remote_config()['url'] == 'https://env.example/transcribe'
    body = {'transcriber_type': 'remote-asr', 'remote': {'url': 'https://new.example/asr', 'api_key': 'saved-secret', 'language': 'zh', 'timestamps': True, 'diarization': True, 'chunk_seconds': 90, 'trust_env': False}}
    result = client.put('/api/settings/transcriber', json=body)
    assert result.status_code == 200
    assert 'saved-secret' not in result.text
    fresh = TranscriberConfigManager(str(configured.path))
    assert fresh.remote_config()['url'] == 'https://new.example/asr'
    assert fresh.remote_config()['chunk_seconds'] == 90
    body['remote']['api_key'] = ''
    client.put('/api/settings/transcriber', json=body)
    assert fresh.remote_config()['api_key'] == 'saved-secret'
    body['remote']['clear_api_key'] = True
    client.put('/api/settings/transcriber', json=body)
    assert fresh.remote_config()['api_key'] == ''
    assert 'environment-secret' not in client.get('/api/settings/ai').text
    assert 'saved-secret' not in client.get('/api/settings/ai').text
    # Updating local-engine selection must preserve the complete remote config.
    client.put('/api/settings/transcriber', json={'transcriber_type': 'fast-whisper', 'whisper_model_size': 'base'})
    assert fresh.remote_config()['language'] == 'zh'


def test_remote_test_uses_draft_without_persisting_and_returns_text(client, configured, monkeypatch):
    seen = []
    def upload(self, audio):
        seen.append((self.url, self.model, self.api_key, audio.read_bytes()))
        return {'text': '测试成功', 'segments': [{'start': 0, 'end': 1, 'text': '测试成功'}]}
    monkeypatch.setattr(RemoteASRTranscriber, '_upload', upload)
    config = {'url': 'https://asr.example/audio/transcriptions', 'api_key': 'audio-secret', 'protocol': 'openai', 'model': 'whisper-1'}
    response = client.post('/api/settings/transcriber/test', data={'config': json.dumps(config)}, files={'audio': ('sample.wav', b'audio bytes', 'audio/wav')})
    assert response.status_code == 200
    assert response.json()['data']['text'] == '测试成功'
    assert response.json()['data']['timestamps_available'] is True
    assert seen == [(config['url'], 'whisper-1', 'audio-secret', b'audio bytes')]
    assert not configured.path.exists()
    assert 'audio-secret' not in response.text


@pytest.mark.parametrize('protocol', ['custom', 'openai'])
def test_asr_upload_forwards_configured_protocol_key_and_model(monkeypatch, tmp_path, protocol):
    seen = []
    class HTTP:
        def __init__(self, **kwargs):
            seen.append(kwargs)
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def post(self, url, **kwargs):
            seen.append({'url': url, **kwargs})
            return httpx.Response(200, json={'text': 'recognized'}, request=httpx.Request('POST', url))
    monkeypatch.setattr('app.transcriber.remote_asr.httpx.Client', HTTP)
    audio = tmp_path / 'sample.wav'
    audio.write_bytes(b'test')
    cfg = {**TranscriberConfigManager.remote_defaults(), 'url': 'https://asr.example/transcribe', 'api_key': 'test-secret', 'protocol': protocol, 'model': 'custom-model', 'timestamps': True, 'trust_env': False}
    transcriber = RemoteASRTranscriber(remote_config=cfg)
    assert transcriber._upload(audio)['text'] == 'recognized'
    assert seen[0]['trust_env'] is False
    assert seen[1]['headers']['Authorization'] == 'Bearer test-secret'
    assert seen[1]['data']['model'] == 'custom-model'
    if protocol == 'openai':
        assert seen[1]['data']['response_format'] == 'verbose_json'
        assert 'normalize_numbers' not in seen[1]['data']
    else:
        assert seen[1]['data']['timestamps'] == 'true'


def test_remote_settings_reject_missing_model_and_invalid_limits(client, configured):
    assert client.put('/api/settings/transcriber', json={'transcriber_type': 'remote-asr', 'remote': {'url': 'https://example.com/asr', 'protocol': 'openai'}}).status_code == 400
    assert client.put('/api/settings/transcriber', json={'transcriber_type': 'remote-asr', 'remote': {'url': 'https://example.com/asr', 'timeout': -1}}).status_code == 422
    assert client.put('/api/settings/transcriber', json={'transcriber_type': 'typo'}).status_code == 422
    assert not configured.path.exists()


def test_explicit_service_does_not_inherit_other_services_default_model(client, configured):
    create(client, name='Default', model_name='default-chat', set_default=True)
    other = create(client, name='Other', model_name='other-chat')
    with SessionLocal() as db:
        config, name = note_service.resolve_model(db, other, None)
        assert name == 'other-chat'
        assert config.name == 'Other'
    assert client.patch('/api/settings/ai', json={'default_provider_id': other, 'default_model_name': 'default-chat'}).status_code == 400
