"""Task-local progress reporting, shared by downloaders and ASR adapters."""
from contextlib import contextmanager
from contextvars import ContextVar

_sink = ContextVar('processing_progress_sink', default=None)


def report(stage: str, **details) -> None:
    sink = _sink.get()
    if sink is not None:
        sink(stage, details)


@contextmanager
def reporting(sink):
    token = _sink.set(sink)
    try:
        yield
    finally:
        _sink.reset(token)
