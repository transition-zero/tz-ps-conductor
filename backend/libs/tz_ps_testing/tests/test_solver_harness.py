from __future__ import annotations

import json
import math
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path

import duckdb
import pytest
from pydantic import ValidationError
from tz_ps_duckdb_filesystem import RUN_VALUES_URL, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import RUN_VALUES_COLUMNS, ObjectKey, SolveOptions
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
    NetworkHandover,
    SolveCancelledError,
    SolveError,
    SolveOptionsBuilder,
    SolveRequest,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solver_harness import (
    Report,
    ReportedOutput,
    SolverHarness,
    SolveUntilCancelled,
    build_harnessed_solver,
    is_next_run_instructed,
    is_run_instruction_claimed,
    write_next_run_instruction,
)

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_TIMESTEPS = ["2030-01-01T00:00:00", "2030-01-01T01:00:00"]
_REPORT = Report(
    outputs=[
        ReportedOutput(component_type="Generator", component="gas", attribute="p", values=[7, 8])
    ]
)


class _WrappedSolver(SolveOptionsBuilder, MeasuresWriter):
    framework = "PyPSA"

    def __init__(self) -> None:
        self.solved: list[str] = []
        self.measured: list[str] = []
        self.built = SolveOptions()

    def is_provisioned(self) -> bool:
        return False

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        return self.built

    def write_measures(self, request: MeasuresRequest) -> None:
        self.measured.append(request.solve_id)

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.solved.append(request.solve_id)
        return request.output_handover


class _CancelledAtTheSecondAsk:
    def __init__(self) -> None:
        self.asked = 0

    def is_cancelled(self) -> bool:
        self.asked += 1
        return self.asked >= 2


def _build_request(store: InMemoryObjectStore, run_id: str) -> SolveRequest:
    given = NetworkHandover(
        store, topology=ObjectKey(f"{run_id}/in.json"), series=ObjectKey(f"{run_id}/in.parquet")
    )
    with given.open_topology_for_write() as stream:
        document = {"metadata": {"name": "baseline"}, "timesteps": _TIMESTEPS, "parameters": []}
        stream.write(json.dumps(document).encode("utf-8"))
    output = NetworkHandover(
        store, topology=ObjectKey(f"{run_id}/out.json"), series=ObjectKey(f"{run_id}/out.parquet")
    )
    return SolveRequest(
        solve_id=run_id, params={}, input_handover=given, output_handover=output, method="optimize"
    )


def _read_series(handover: NetworkHandover) -> list[tuple[object, ...]]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=handover.series))
        return connection.execute(
            f"SELECT * FROM read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()


def _read_run_values(handover: NetworkHandover) -> tuple[list[str], list[tuple[object, ...]]]:
    assert handover.run_values is not None
    with duckdb.connect() as connection:
        connection.register_filesystem(
            StoredObjectFileSystem(series=handover.series, run_values=handover.run_values)
        )
        read = connection.execute(f"SELECT * FROM read_parquet('{RUN_VALUES_URL}')")
        return [column[0] for column in read.description], read.fetchall()


@pytest.fixture
def configure(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[[dict[str, object]], None]]:
    """Replaces the config, which on a developer's machine may name a control directory."""

    def write(config: dict[str, object]) -> None:
        monkeypatch.setenv(ENV_VAR, json.dumps(config))
        clear_dependencies()

    yield write
    clear_dependencies()


def test_a_run_no_instruction_names_goes_to_the_wrapped_solver(tmp_path: Path) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)

    # Act
    harness.solve(_build_request(InMemoryObjectStore(), "run-1"))

    # Assert
    assert wrapped.solved == ["run-1"]


def test_the_next_run_reports_what_it_is_told_and_solves_nothing(tmp_path: Path) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)
    request = _build_request(InMemoryObjectStore(), "run-1")

    # Act
    solved = harness.solve(request)

    # Assert
    assert wrapped.solved == []
    with solved.open_topology_for_read() as stream:
        document = json.loads(stream.read())
    assert document["status"] == "succeeded"
    assert document["timesteps"] == _TIMESTEPS
    assert document["metadata"] == {"name": "baseline"}
    assert _read_series(solved) == [
        ("Generator", "gas", "p", 0, 7.0),
        ("Generator", "gas", "p", 1, 8.0),
    ]


def test_a_reported_run_writes_an_empty_set_of_run_values(tmp_path: Path) -> None:
    # Arrange
    harness = SolverHarness(_WrappedSolver(), tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)
    store = InMemoryObjectStore()
    request = _build_request(store, "run-1")
    output = NetworkHandover(
        store,
        topology=ObjectKey("run-1/out.json"),
        series=ObjectKey("run-1/out.parquet"),
        run_values=ObjectKey("run-1/run_values.parquet"),
    )

    # Act
    solved = harness.solve(replace(request, output_handover=output))

    # Assert
    assert _read_run_values(solved) == (list(RUN_VALUES_COLUMNS), [])


def test_an_instruction_reads_as_claimed_once_its_run_starts(tmp_path: Path) -> None:
    # Arrange
    harness = SolverHarness(_WrappedSolver(), tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)
    before = is_run_instruction_claimed(tmp_path, "run-1")

    # Act
    harness.solve(_build_request(InMemoryObjectStore(), "run-1"))

    # Assert
    assert before is False
    assert is_run_instruction_claimed(tmp_path, "run-1") is True
    assert is_run_instruction_claimed(tmp_path, "run-2") is False


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf])
def test_a_report_of_a_value_that_is_not_finite_is_refused(value: float) -> None:
    with pytest.raises(ValidationError):
        ReportedOutput(component_type="Generator", component="gas", attribute="p", values=[value])


def test_an_attempt_of_the_same_run_finds_its_instruction_again(tmp_path: Path) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)
    store = InMemoryObjectStore()
    harness.solve(_build_request(store, "run-1"))

    # Act
    harness.solve(_build_request(store, "run-1"))
    harness.solve(_build_request(store, "run-2"))

    # Assert
    assert wrapped.solved == ["run-2"]


def test_an_instruction_waits_until_a_run_takes_it(tmp_path: Path) -> None:
    # Arrange
    harness = SolverHarness(_WrappedSolver(), tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)
    waiting = is_next_run_instructed(tmp_path)

    # Act
    harness.solve(_build_request(InMemoryObjectStore(), "run-1"))

    # Assert
    assert waiting
    assert not is_next_run_instructed(tmp_path)


def test_an_instruction_taken_back_leaves_the_next_run_to_the_wrapped_solver(
    tmp_path: Path,
) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)
    write_next_run_instruction(tmp_path, _REPORT)

    # Act
    write_next_run_instruction(tmp_path, None)
    harness.solve(_build_request(InMemoryObjectStore(), "run-1"))

    # Assert
    assert wrapped.solved == ["run-1"]


def test_a_run_told_to_solve_until_cancelled_ends_when_it_is_cancelled(tmp_path: Path) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)
    write_next_run_instruction(tmp_path, SolveUntilCancelled())
    cancellation = _CancelledAtTheSecondAsk()
    request = replace(_build_request(InMemoryObjectStore(), "run-1"), cancellation=cancellation)

    # Act
    with pytest.raises(SolveCancelledError):
        harness.solve(request)

    # Assert
    assert cancellation.asked == 2
    assert wrapped.solved == []


class _NeverCancelled:
    def is_cancelled(self) -> bool:
        return False


def test_a_run_told_to_solve_until_cancelled_fails_once_nothing_cancels_it_in_time(
    tmp_path: Path,
) -> None:
    # Arrange
    harness = SolverHarness(_WrappedSolver(), tmp_path, give_up_after_seconds=0.0)
    write_next_run_instruction(tmp_path, SolveUntilCancelled())
    request = replace(
        _build_request(InMemoryObjectStore(), "run-1"), cancellation=_NeverCancelled()
    )

    # Act
    with pytest.raises(SolveError, match="no cancel"):
        harness.solve(request)


def test_the_harness_forwards_what_the_wrapped_solver_offers(tmp_path: Path) -> None:
    # Arrange
    wrapped = _WrappedSolver()
    harness = SolverHarness(wrapped, tmp_path)
    request = _build_request(InMemoryObjectStore(), "run-1")
    measures = MeasuresRequest(
        solve_id="run-1", measures=frozenset({"opex"}), handover=request.output_handover
    )

    # Act
    options = harness.build_solve_options(SolveOptions())
    harness.write_measures(measures)

    # Assert
    assert harness.framework == "PyPSA"
    assert harness.is_provisioned() is False
    assert options is wrapped.built
    assert wrapped.measured == ["run-1"]


def test_a_config_with_no_harness_section_leaves_the_solver_as_it_is(
    configure: Callable[[dict[str, object]], None],
) -> None:
    # Arrange
    configure({})
    wrapped = _WrappedSolver()

    # Act
    adapted = build_harnessed_solver(wrapped)

    # Assert
    assert adapted is wrapped


def test_a_config_naming_a_control_directory_wraps_the_solver(
    configure: Callable[[dict[str, object]], None], tmp_path: Path
) -> None:
    # Arrange
    configure({"solver_harness": {"control_directory": str(tmp_path)}})

    # Act
    adapted = build_harnessed_solver(_WrappedSolver())

    # Assert
    assert isinstance(adapted, SolverHarness)
