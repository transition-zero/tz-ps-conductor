"""``LocalProcessSolver.write_measures`` works out measures in a process of its own, as a
solve runs, against stand-ins from ``tz_ps_testing.solve_process_stand_ins``."""

from __future__ import annotations

import functools
import os
import pickle
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveError, SolveRequest
from tz_ps_runner import LocalProcessSolver, PreparedMeasuresFactory, SolveProcessSettings
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_POLL_SECONDS = 0.01


class _Inner:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the inner solver must not solve in this process")


class _InnerWritingMeasures(_Inner):
    measures_revision = "7"

    def write_measures(self, request: MeasuresRequest) -> None:
        raise AssertionError("the inner solver must not work out measures in this process")


def _solver(
    tmp_path: Path,
    build_prepared_measures: PreparedMeasuresFactory | None,
    inner: _Inner | None = None,
) -> LocalProcessSolver:
    settings = SolveProcessSettings(
        stand_ins.build_a_success,
        tmp_path / "work",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        _POLL_SECONDS,
        build_prepared_measures,
    )
    return LocalProcessSolver(inner or _InnerWritingMeasures(), settings)


def _request() -> MeasuresRequest:
    return MeasuresRequest(
        solve_id="run-1",
        measures=frozenset({"supply", "revenue"}),
        handover=NetworkHandover(
            InMemoryObjectStore(),
            topology=ObjectKey("measures/topology.json"),
            series=ObjectKey("measures/series.parquet"),
            run_values=ObjectKey("measures/run_values.parquet"),
        ),
    )


def test_the_measures_are_worked_out_in_another_process(tmp_path: Path) -> None:
    # Arrange
    kept = tmp_path / "kept"

    # Act
    _solver(
        tmp_path, functools.partial(stand_ins.build_measures_that_keep_their_request, kept)
    ).write_measures(_request())

    # Assert
    pid, solve_id, measures = pickle.loads(kept.read_bytes())
    assert pid != os.getpid()
    assert (solve_id, measures) == ("run-1", frozenset({"supply", "revenue"}))


def test_a_refusal_in_the_process_is_raised_with_its_reason(tmp_path: Path) -> None:
    refuse = functools.partial(
        stand_ins.build_a_measures_refusal, FailureReason.SOLVER_ERROR, "a statistic raised"
    )

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, refuse).write_measures(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "a statistic raised",
    )


def test_a_solver_that_cannot_work_out_measures_is_refused_before_any_process_starts(
    tmp_path: Path,
) -> None:
    kept = tmp_path / "kept"
    solver = _solver(
        tmp_path,
        functools.partial(stand_ins.build_measures_that_keep_their_request, kept),
        _Inner(),
    )

    with pytest.raises(SolveError):
        solver.write_measures(_request())

    assert not kept.exists()


def test_the_measures_revision_is_the_wrapped_solvers(tmp_path: Path) -> None:
    solver = _solver(tmp_path, None)

    assert solver.measures_revision == "7"


def test_a_wrapped_solver_that_cannot_work_out_measures_gives_no_measures_revision(
    tmp_path: Path,
) -> None:
    solver = _solver(tmp_path, None, _Inner())

    assert solver.measures_revision == ""
