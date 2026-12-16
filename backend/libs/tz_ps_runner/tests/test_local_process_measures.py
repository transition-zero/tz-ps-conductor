"""``LocalProcessSolver.write_measures`` works out measures in a process of its own, as a
solve runs, against stand-ins from ``tz_ps_testing.solve_process_stand_ins``."""

from __future__ import annotations

import functools
import os
import pickle
import sys
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, ObjectKey
from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveError, SolveRequest
from tz_ps_runner import LocalProcessSolver, PreparedMeasuresFactory, SolveProcessSettings
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_POLL_SECONDS = 0.01
_SMALL_LIMIT_BYTES = 256 * 1024**2
_HOLD_SECONDS = 15.0
"""Long enough for the parent's watch to see the footprint, and the parent kills the child
before it ends."""
_WATCHED_HOLD_SECONDS = 1.0
"""Ten times the parent's footprint poll, so a watch against the wrong limit sees the
footprint, and a solve under the right limit still ends quickly."""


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
    measures_memory_limit_bytes: int = stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
) -> LocalProcessSolver:
    settings = SolveProcessSettings(
        stand_ins.build_a_success,
        tmp_path / "work",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        _POLL_SECONDS,
        build_prepared_measures,
        measures_memory_limit_bytes=measures_memory_limit_bytes,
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


def _build_solve_request() -> SolveRequest:
    return SolveRequest(
        method="optimize",
        solve_id="run-1",
        params={},
        input_handover=_build_handover("input"),
        output_handover=_build_handover("output"),
    )


def _build_handover(name: str) -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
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


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_measures_that_use_more_than_the_measures_limit_are_out_of_memory(
    tmp_path: Path,
) -> None:
    """The solve limit is roomy, so only the measures limit can stop this write."""
    hold = functools.partial(
        stand_ins.build_measures_that_hold_a_footprint,
        3 * _SMALL_LIMIT_BYTES // 2,
        _HOLD_SECONDS,
    )

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, hold, measures_memory_limit_bytes=_SMALL_LIMIT_BYTES).write_measures(
            _request()
        )

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "the measures job went over its memory limit of 256.0 MiB",
    )


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_a_measures_process_that_sends_no_response_names_the_measures_job(
    tmp_path: Path,
) -> None:
    build_prepared_measures = functools.partial(stand_ins.exit_without_a_response, 7)

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, build_prepared_measures).write_measures(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the measures job process exited with code 7 and sent no response",
    )


def test_a_solve_is_not_held_to_the_measures_limit(tmp_path: Path) -> None:
    request = _build_solve_request()
    build_prepared_solve = functools.partial(
        stand_ins.build_a_held_footprint, 3 * _SMALL_LIMIT_BYTES // 2, _WATCHED_HOLD_SECONDS
    )
    settings = SolveProcessSettings(
        build_prepared_solve,
        tmp_path / "work",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        _POLL_SECONDS,
        measures_memory_limit_bytes=_SMALL_LIMIT_BYTES,
    )

    handover = LocalProcessSolver(_InnerWritingMeasures(), settings).solve(request)

    assert handover is request.output_handover


def test_the_measures_revision_is_the_wrapped_solvers(tmp_path: Path) -> None:
    solver = _solver(tmp_path, None)

    assert solver.measures_revision == "7"


def test_a_wrapped_solver_that_cannot_work_out_measures_gives_no_measures_revision(
    tmp_path: Path,
) -> None:
    solver = _solver(tmp_path, None, _Inner())

    assert solver.measures_revision == ""
