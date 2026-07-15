"""Phase 3: the backend registry, keyed by framework name.

This is the lookup seam. dw_models stays pure (models are just models), so the
backend is not bolted onto Framework; the runner holds a registry keyed by the
same tidied framework name, so get_backend(network.framework) resolves the
backend an adapter registered for that framework.
"""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    CompletionSink,
    JobId,
    SolverBackend,
    UnknownBackendError,
    get_backend,
    register_backend,
)


class _StubBackend(SolverBackend):
    def is_provisioned(self) -> bool:
        return True

    def submit(
        self,
        job_id: JobId,
        model: NetworkModel,
        params: Mapping[str, object],
        on_complete: CompletionSink,
    ) -> None:
        return None


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level registry state."""
    monkeypatch.setattr("tz_ps_runner.registry._backends", {})


def test_register_then_get_round_trips() -> None:
    backend = _StubBackend()

    register_backend("pypsa", backend)

    assert get_backend("pypsa") is backend


def test_lookup_is_insensitive_to_case_and_whitespace() -> None:
    # Matches Framework's key tidying so network.framework resolves regardless
    # of how the adapter spelled the name at registration.
    backend = _StubBackend()
    register_backend("PyPSA", backend)

    assert get_backend("  pypsa ") is backend


def test_get_unregistered_backend_raises() -> None:
    with pytest.raises(UnknownBackendError):
        get_backend("osemosys")


def test_re_register_returns_existing_and_does_not_replace() -> None:
    first = _StubBackend()
    second = _StubBackend()

    register_backend("pypsa", first)
    returned = register_backend("pypsa", second)

    assert returned is first
    assert get_backend("pypsa") is first
