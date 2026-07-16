"""Discovery: entry-point solver classes are instantiated and registered."""

from __future__ import annotations

import importlib.metadata
from collections.abc import Mapping

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import SolverRegistry


class _FauxSolver:
    framework = "faux"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return None


def _entry_point(load: object) -> importlib.metadata.EntryPoint:
    ep = importlib.metadata.EntryPoint(name="faux", value="x:y", group="tz_ps_runner.solvers")
    object.__setattr__(ep, "load", load)
    return ep


def test_discover_registers_each_entry_point_class(monkeypatch: pytest.MonkeyPatch) -> None:
    ep = _entry_point(lambda: _FauxSolver)
    monkeypatch.setattr(importlib.metadata, "entry_points", lambda group: [ep])
    registry = SolverRegistry()

    registry.discover()

    assert isinstance(registry.get("faux"), _FauxSolver)


def test_discover_is_idempotent(monkeypatch: pytest.MonkeyPatch) -> None:
    loads = {"n": 0}

    def load() -> type:
        loads["n"] += 1
        return _FauxSolver

    monkeypatch.setattr(importlib.metadata, "entry_points", lambda group: [_entry_point(load)])
    registry = SolverRegistry()

    registry.discover()
    registry.discover()

    assert loads["n"] == 1
