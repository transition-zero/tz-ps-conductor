from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_models.snapshot_weightings import WeightingProblem

from tests.acceptance.drivers.python_api.run import PythonRunDriver
from tz_ps_conductor import NetworkNotSolvedError

_REFUSAL = InvalidSnapshotWeightingsError([WeightingProblem("objective[1]", "at 01:00")])


class _Run:
    def __init__(self, events: list[str], run_id: str = "run-1") -> None:
        self.run_id = run_id
        self._events = events

    def cancel(self) -> None:
        self._events.append("cancelled")

    def find_outcome(self) -> object:
        self._events.append("polled")
        return "ended"


class _Project:
    """Answers each solve in turn: a run, or a refusal to raise."""

    def __init__(
        self,
        answers: list[_Run | InvalidSnapshotWeightingsError],
        events: list[str],
        groups: list[Any] | None = None,
    ) -> None:
        self._answers = answers
        self._events = events
        self._groups = groups or []
        self.read_run_ids: list[str | None] = []

    def get_network_record(self, network: str) -> Any:
        return SimpleNamespace(version=SimpleNamespace(version_id="v1"))

    def get_network(self, network: str) -> Any:
        return SimpleNamespace(solve=self._solve)

    def list_versions(self, network: str) -> list[Any]:
        return []

    def _solve(
        self, *, method: str | None, params: dict[str, Any], idempotency_key: str | None
    ) -> _Run:
        answer = self._answers.pop(0)
        if isinstance(answer, InvalidSnapshotWeightingsError):
            raise answer
        return answer

    def get_results(self, network: str, *, run_id: str | None = None) -> Any:
        self._events.append("read")
        self.read_run_ids.append(run_id)
        return SimpleNamespace(
            version="v2",
            find_component=lambda component_type, name: SimpleNamespace(p=[7.0]),
        )

    def read_run_values(self, network: str, query: Any, *, version_id: str) -> Any:
        return SimpleNamespace(groups=self._groups)


def _build_driver(solver_harness: Path, answering: _Project) -> PythonRunDriver:
    driver = PythonRunDriver(solver_harness)

    def find_project(project: str) -> Any:
        return answering

    driver._find_project = find_project  # type: ignore[method-assign]
    return driver


def _claim_on_second_probe(events: list[str]) -> Any:
    def is_run_claimed(run_id: str) -> bool:
        claimed = any(event.startswith("unclaimed") for event in events)
        events.append(f"{'claimed' if claimed else 'unclaimed'} {run_id}")
        return claimed

    return is_run_claimed


def test_a_refused_submission_leaves_no_instruction_and_fails_a_check_naming_the_refusal(
    tmp_path: Path,
) -> None:
    # Arrange
    driver = _build_driver(tmp_path / "solver_harness", _Project([_REFUSAL], []))
    driver.has_solver_solving_until_cancelled()

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list((tmp_path / "solver_harness").iterdir()) == []
    with pytest.raises(AssertionError, match="snapshot weightings refused"):
        driver.confirm_succeeded()


def test_a_refused_solve_is_kept_as_the_refusal(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver(tmp_path / "solver_harness", _Project([_REFUSAL], []))

    # Act
    driver.solve("acme", "baseline", "PyPSA", {})

    # Assert
    driver.confirm_solve_refused("objective[1]", "01:00")


def test_a_second_submission_refused_forgets_the_first_run(tmp_path: Path) -> None:
    # Arrange
    events: list[str] = []
    driver = _build_driver(tmp_path / "solver_harness", _Project([_Run(events), _REFUSAL], events))
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list((tmp_path / "solver_harness").iterdir()) == []
    with pytest.raises(AssertionError, match="snapshot weightings refused"):
        driver.cancel()
    assert "cancelled" not in events


def test_a_second_submission_does_not_replay_the_first_runs_instruction(tmp_path: Path) -> None:
    # Arrange
    events: list[str] = []
    solver_harness = tmp_path / "solver_harness"
    driver = _build_driver(solver_harness, _Project([_Run(events), _Run(events)], events))
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})
    (solver_harness / "next.json").rename(solver_harness / "run-1.json")

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert not (solver_harness / "next.json").exists()


def test_an_output_is_read_once_the_submitted_run_ends(tmp_path: Path) -> None:
    # Arrange
    events: list[str] = []
    driver = _build_driver(tmp_path / "solver_harness", _Project([_Run(events)], events))
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    driver.confirm_output("Generator", "gas", "p", [7.0])

    # Assert
    assert events == ["polled", "read"]


def test_an_output_is_read_from_the_results_of_the_submitted_run(tmp_path: Path) -> None:
    # Arrange
    project = _Project([_Run([], "run-2")], [])
    driver = _build_driver(tmp_path / "solver_harness", project)
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    driver.confirm_output("Generator", "gas", "p", [7.0])

    # Assert
    assert project.read_run_ids == ["run-2"]


def test_a_group_missing_a_snapshot_fails_its_values_over_time(tmp_path: Path) -> None:
    # Arrange
    gap = SimpleNamespace(group=("gas",), values=[20.0, None, 20.0], total=40.0)
    driver = _build_driver(tmp_path / "solver_harness", _Project([_Run([])], [], [gap]))
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.confirm_measure_groups_over_time("supply", {}, ["carrier"], {("gas",): [20.0, 20.0]})

    # Assert
    assert "None" in str(failed.value)


def test_a_run_told_to_solve_until_cancelled_is_cancelled_once_its_solve_starts(
    tmp_path: Path,
) -> None:
    # Arrange
    events: list[str] = []
    driver = _build_driver(tmp_path / "solver_harness", _Project([_Run(events, "run-2")], events))
    driver._is_run_claimed = _claim_on_second_probe(events)  # type: ignore[method-assign]
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    driver.cancel()

    # Assert
    assert events == ["unclaimed run-2", "claimed run-2", "cancelled"]


def test_a_run_waits_for_its_own_instruction_to_be_claimed_before_it_is_cancelled(
    tmp_path: Path,
) -> None:
    # Arrange
    events: list[str] = []
    driver = _build_driver(tmp_path / "solver_harness", _Project([_Run(events, "run-2")], events))
    driver._is_run_claimed = _claim_on_second_probe(events)  # type: ignore[method-assign]
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})
    driver.has_solver_reporting({("Generator", "gas", "p"): [7.0]})

    # Act
    driver.cancel()

    # Assert
    assert events == ["unclaimed run-2", "claimed run-2", "cancelled"]


def _build_driver_calculating(answers: list[Any], solver_harness: Path) -> PythonRunDriver:
    def calculate_derived_values(network: str) -> Any:
        answer = answers.pop(0)
        if isinstance(answer, NetworkNotSolvedError):
            raise answer
        return answer

    project = SimpleNamespace(calculate_derived_values=calculate_derived_values)
    return _build_driver(solver_harness, project)  # type: ignore[arg-type]


_NOT_SOLVED = NetworkNotSolvedError("acme", "baseline", "never solved")
_CALCULATION = SimpleNamespace(record=SimpleNamespace(timesteps=["t1"]), results=[])


def test_a_calculation_after_a_refusal_is_not_taken_as_refused(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_calculating([_NOT_SOLVED, _CALCULATION], tmp_path)
    driver.calculate_results_derived_values("acme", "baseline")

    # Act
    driver.calculate_results_derived_values("acme", "baseline")

    # Assert
    with pytest.raises(AssertionError, match="expected a NetworkNotSolvedError"):
        driver.confirm_calculation_refused_as_unsolved()


def test_a_refusal_after_a_calculation_leaves_no_values_to_check(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_calculating([_CALCULATION, _NOT_SOLVED], tmp_path)
    driver.calculate_results_derived_values("acme", "baseline")

    # Act
    driver.calculate_results_derived_values("acme", "baseline")

    # Assert
    with pytest.raises(AssertionError, match="expected derived values worked out"):
        driver.confirm_calculated_snapshots(["t1"])
