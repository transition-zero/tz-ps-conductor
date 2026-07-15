"""Phase 5: the local PyPSA backend and its import-time registration.

This lands the *seam* for PyPSA: importing tz_ps_pypsa registers a real backend
under the "pypsa" framework, and its is_provisioned() truthfully reflects whether
the pypsa runtime is installed. The actual NetworkModel -> pypsa.Network
conversion + optimize is deliberately out of scope here (it needs pypsa as a
runtime dep and a converter); this proves the backend plugs into the seam and
fails cleanly when the solver runtime is absent.
"""

from __future__ import annotations

import importlib.util

import pytest
import tz_ps_pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_pypsa.solving import LocalPyPSABackend
from tz_ps_runner import JobId, Outcome, get_backend


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


def test_importing_the_package_registers_a_pypsa_backend() -> None:
    backend = get_backend(tz_ps_pypsa.FRAMEWORK_NAME)

    assert isinstance(backend, LocalPyPSABackend)


def test_is_provisioned_reflects_pypsa_availability() -> None:
    backend = LocalPyPSABackend()

    assert backend.is_provisioned() == _pypsa_installed()


def test_submit_without_the_runtime_fails_the_job_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Force the unprovisioned branch regardless of the test environment.
    monkeypatch.setattr("tz_ps_pypsa.solving._pypsa_is_importable", lambda: False)
    backend = LocalPyPSABackend()
    captured: list[Outcome] = []

    backend.submit(
        JobId("j1"),
        NetworkModel(name="n", framework="pypsa"),
        {},
        lambda _jid, outcome: captured.append(outcome),
    )

    assert len(captured) == 1
    assert captured[0].is_success is False
    assert captured[0].failure_reason == "solver_not_provisioned"


def test_submit_with_runtime_but_no_converter_is_not_implemented_yet(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # When pypsa *is* present, the convert+optimize path is the marked gap. It
    # raises loudly rather than silently pretending to solve.
    monkeypatch.setattr("tz_ps_pypsa.solving._pypsa_is_importable", lambda: True)
    backend = LocalPyPSABackend()

    with pytest.raises(NotImplementedError):
        backend.submit(
            JobId("j1"),
            NetworkModel(name="n", framework="pypsa"),
            {},
            lambda _jid, _outcome: None,
        )
