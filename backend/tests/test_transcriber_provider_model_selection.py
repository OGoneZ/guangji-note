"""Model-selection contract tests without loading the Whisper runtime."""
import importlib.util
import pathlib
import sys
import types


ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "app" / "transcriber" / "transcriber_provider.py"


class _Logger:
    def info(self, *_args, **_kwargs):
        pass

    def warning(self, *_args, **_kwargs):
        pass

    def error(self, *_args, **_kwargs):
        pass


class _Whisper:
    def __init__(self, model_size, device):
        self.model_size = model_size
        self.device = device


def _stub(monkeypatch, name, **attrs):
    module = types.ModuleType(name)
    for key, value in attrs.items():
        setattr(module, key, value)
    monkeypatch.setitem(sys.modules, name, module)


def _load_provider(monkeypatch):
    _stub(monkeypatch, "app")
    _stub(monkeypatch, "app.transcriber")
    _stub(monkeypatch, "app.utils")
    _stub(monkeypatch, "app.transcriber.groq", GroqTranscriber=object)
    _stub(monkeypatch, "app.transcriber.whisper", WhisperTranscriber=_Whisper)
    _stub(monkeypatch, "app.transcriber.bcut", BcutTranscriber=object)
    _stub(monkeypatch, "app.transcriber.kuaishou", KuaishouTranscriber=object)
    _stub(monkeypatch, "app.utils.logger", get_logger=lambda _name: _Logger())

    spec = importlib.util.spec_from_file_location("transcriber_provider_under_test", MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_explicit_whisper_model_overrides_docker_default(monkeypatch):
    """A saved UI choice must not be replaced by WHISPER_MODEL_SIZE."""
    provider = _load_provider(monkeypatch)
    monkeypatch.setenv("WHISPER_MODEL_SIZE", "tiny")

    transcriber = provider.get_transcriber(
        transcriber_type="fast-whisper",
        model_size="large-v3-turbo",
        device="cpu",
    )

    assert transcriber.model_size == "large-v3-turbo"


def test_switching_whisper_models_rebuilds_the_cached_instance(monkeypatch):
    """Caching only by transcriber type would keep returning the first model."""
    provider = _load_provider(monkeypatch)
    monkeypatch.delenv("WHISPER_MODEL_SIZE", raising=False)

    base = provider.get_transcriber("fast-whisper", model_size="base", device="cpu")
    turbo = provider.get_transcriber("fast-whisper", model_size="large-v3-turbo", device="cpu")

    assert turbo is not base
    assert turbo.model_size == "large-v3-turbo"


def test_remote_asr_selection_passes_endpoint_without_loading_whisper(monkeypatch):
    provider = _load_provider(monkeypatch)

    class Remote:
        def __init__(self, **kwargs):
            self.config = kwargs

    _stub(monkeypatch, "app.transcriber.remote_asr", RemoteASRTranscriber=Remote)
    monkeypatch.setenv("REMOTE_ASR_URL", "https://asr.example/v1/audio/transcriptions")
    monkeypatch.setenv("REMOTE_ASR_TRUST_ENV", "false")
    result = provider.get_transcriber("remote-asr")
    assert isinstance(result, Remote)
    assert result.config["url"] == "https://asr.example/v1/audio/transcriptions"
    assert result.config["trust_env"] is False
    assert provider._transcribers[provider.TranscriberType.FAST_WHISPER] is None


def test_saved_remote_configuration_rebuilds_cached_adapter(monkeypatch):
    provider = _load_provider(monkeypatch)

    class Remote:
        def __init__(self, **kwargs):
            self.config = dict(kwargs['remote_config'])

    _stub(monkeypatch, 'app.transcriber.remote_asr', RemoteASRTranscriber=Remote)
    first_config = {'url': 'https://saved.example/transcribe', 'timeout': 60, 'trust_env': False, 'api_key': 'old', 'model': 'one'}
    first = provider.get_transcriber('remote-asr', remote_config=first_config)
    same = provider.get_transcriber('remote-asr', remote_config=first_config)
    second = provider.get_transcriber('remote-asr', remote_config={**first_config, 'api_key': 'new', 'model': 'two'})
    assert same is first
    assert second is not first
    assert second.config['api_key'] == 'new'
    assert second.config['model'] == 'two'
