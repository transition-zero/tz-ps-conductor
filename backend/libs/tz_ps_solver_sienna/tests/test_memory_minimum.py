from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    RuntimeAllowances,
    SolveError,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_TWO_GIB = 2 * 1024**3


def test_the_runtime_needs_a_solve_memory_limit_of_at_least_3_gib() -> None:
    assert MINIMUM_SOLVE_MEMORY_LIMIT_BYTES == 3_221_225_472


def _handover(store: InMemoryObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _solve_under(limit: int | None) -> SolveError:
    store = InMemoryObjectStore()
    dependencies = SolverDependencies(store, runtime_allowances=RuntimeAllowances(limit))
    request = SolveRequest("run-1", {}, _handover(store, "input"), _handover(store, "output"))
    with pytest.raises(SolveError) as raised:
        SiennaSolver(dependencies).solve(request)
    return raised.value


@pytest.fixture
def no_runtime(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.setenv("PATH", str(tmp_path / "empty-path"))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)


def test_a_solve_memory_limit_below_the_minimum_is_refused_before_julia_starts(
    no_runtime: None,
) -> None:
    # Act
    refusal = _solve_under(_TWO_GIB)

    # Assert
    assert refusal.reason is FailureReason.SOLVER_ERROR
    assert refusal.detail == (
        f"compute.solve_memory_limit_bytes is {_TWO_GIB} (2.0 GiB); the Sienna runtime needs "
        "at least 3 GiB"
    )


def test_a_solve_memory_limit_at_the_minimum_is_not_refused(no_runtime: None) -> None:
    # Act
    refusal = _solve_under(MINIMUM_SOLVE_MEMORY_LIMIT_BYTES)

    # Assert
    assert refusal.reason is FailureReason.SOLVER_NOT_PROVISIONED
