from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_models.snapshot_weightings import WeightingProblem

from tests.acceptance.drivers.python_api import run as run_module
from tests.acceptance.drivers.python_api.run import PythonRunDriver

_REFUSAL = InvalidSnapshotWeightingsError([WeightingProblem("objective[1]", "at 01:00")])


class _Run:
    def __init__(self) -> None:
        self.asked = 0

    def find_outcome(self) -> object:
        self.asked += 1
        return "ended"


class _Project:
    """Answers each solve in turn: a run, or a refusal to raise."""

    def __init__(self, answers: list[_Run | InvalidSnapshotWeightingsError]) -> None:
        self._answers = answers

    def get_network(self, network: str) -> Any:
        return SimpleNamespace(solve=self._solve)

    def _solve(self, params: dict[str, Any]) -> _Run:
        answer = self._answers.pop(0)
        if isinstance(answer, InvalidSnapshotWeightingsError):
            raise answer
        return answer

    def get_results(self, network: str) -> Any:
        return SimpleNamespace(find_component=lambda component_type, name: SimpleNamespace(p=[7.0]))


def _use_project(monkeypatch: pytest.MonkeyPatch, project: _Project) -> None:
    monkeypatch.setattr(run_module, "Project", SimpleNamespace(get=lambda name: project))


def test_a_refused_submission_fails_and_leaves_no_instruction(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _use_project(monkeypatch, _Project([_REFUSAL]))
    driver = PythonRunDriver(tmp_path / "solver_harness")
    driver.has_solver_solving_until_cancelled()

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert "snapshot weightings refused" in str(failed.value)
    assert list((tmp_path / "solver_harness").iterdir()) == []


def test_a_refused_solve_is_kept_as_the_refusal(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _use_project(monkeypatch, _Project([_REFUSAL]))
    driver = PythonRunDriver(tmp_path / "solver_harness")

    # Act
    driver.solve("acme", "baseline", "PyPSA", {})

    # Assert
    driver.confirm_solve_refused("objective[1]", "01:00")


def test_a_second_submission_refused_forgets_the_first_run(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    _use_project(monkeypatch, _Project([_Run(), _REFUSAL]))
    driver = PythonRunDriver(tmp_path / "solver_harness")
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    with pytest.raises(AssertionError):
        driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list((tmp_path / "solver_harness").iterdir()) == []
    with pytest.raises(AssertionError, match="found none"):
        driver.cancel()


def test_an_output_is_read_once_the_submitted_run_ends(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    run = _Run()
    _use_project(monkeypatch, _Project([run]))
    driver = PythonRunDriver(tmp_path / "solver_harness")
    driver.submit("acme", "baseline", "PyPSA", {})

    # Act
    driver.confirm_output("Generator", "gas", "p", [7.0])

    # Assert
    assert run.asked > 0
