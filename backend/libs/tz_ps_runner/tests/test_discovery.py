"""Entry-point discovery: installed solver packages self-register.

Each solver package advertises an entry point in the ``tz_ps_runner.solvers``
group whose value is a zero-arg registration hook. discover_solvers() loads and
calls each once (idempotent). This is how a deployment enables a solver by
merely installing its package — no wiring in the app.
"""

from __future__ import annotations

import importlib.metadata
from collections.abc import Mapping

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    JobId,
    Solver,
    discover_solvers,
    get_solver,
    register_solver,
    reset_registry,
)


class _StubSolver(Solver):
    def is_provisioned(self) -> bool:
        return True

    def submit(self, job_id: JobId, model: NetworkModel, params: Mapping[str, object]) -> None:
        return None


@pytest.fixture(autouse=True)
def clean() -> None:
    reset_registry()


def _fake_entry_point() -> importlib.metadata.EntryPoint:
    # A hook that registers a stub solver for framework "faux".
    def register() -> None:
        register_solver("faux", _StubSolver())

    ep = importlib.metadata.EntryPoint(
        name="faux", value="unused:register", group="tz_ps_runner.solvers"
    )
    # EntryPoint.load reads value; patch it to return our hook directly instead.
    object.__setattr__(ep, "load", lambda: register)
    return ep


def test_discover_calls_each_registration_hook(monkeypatch: pytest.MonkeyPatch) -> None:
    ep = _fake_entry_point()
    monkeypatch.setattr(importlib.metadata, "entry_points", lambda group: [ep])

    discover_solvers()

    assert isinstance(get_solver("faux"), _StubSolver)


def test_discover_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = {"n": 0}

    def register() -> None:
        calls["n"] += 1
        register_solver("faux", _StubSolver())

    ep = importlib.metadata.EntryPoint(name="faux", value="x:y", group="tz_ps_runner.solvers")
    object.__setattr__(ep, "load", lambda: register)
    monkeypatch.setattr(importlib.metadata, "entry_points", lambda group: [ep])

    discover_solvers()
    discover_solvers()

    assert calls["n"] == 1
