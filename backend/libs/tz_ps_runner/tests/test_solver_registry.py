"""SolverRegistry: register solvers by their framework, resolve, first-wins."""

from __future__ import annotations

from collections.abc import Mapping

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import SolverRegistry, UnknownSolverError


class _Stub:
    def __init__(self, framework: str) -> None:
        self.framework = framework

    def is_provisioned(self) -> bool:
        return True

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        return None


def test_register_then_get_round_trips() -> None:
    registry = SolverRegistry()
    solver = _Stub("pypsa")

    registry.register(solver)

    assert registry.get("pypsa") is solver


def test_lookup_is_insensitive_to_case_and_whitespace() -> None:
    registry = SolverRegistry()
    solver = _Stub("PyPSA")

    registry.register(solver)

    assert registry.get("  pypsa ") is solver


def test_get_unregistered_framework_raises() -> None:
    with pytest.raises(UnknownSolverError):
        SolverRegistry().get("osemosys")


def test_first_registration_wins() -> None:
    registry = SolverRegistry()
    first = _Stub("pypsa")
    second = _Stub("pypsa")

    registry.register(first)
    registry.register(second)

    assert registry.get("pypsa") is first


def test_a_solver_without_a_framework_is_rejected() -> None:
    with pytest.raises(TypeError, match="framework"):
        SolverRegistry().register(_Stub(""))
