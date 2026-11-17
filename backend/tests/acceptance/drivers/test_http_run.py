from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.acceptance.drivers.http.run import HttpRunDriver

_PROBLEM_JSON = "application/problem+json"


def _build_driver_answering(problem: dict[str, Any], solver_harness: Path) -> HttpRunDriver:
    driver = HttpRunDriver("http://127.0.0.1:1/", solver_harness)

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        return httpx.Response(
            httpx.codes.UNPROCESSABLE_ENTITY,
            json=problem,
            headers={"content-type": _PROBLEM_JSON},
            request=httpx.Request(method, f"http://127.0.0.1:1/api{path}"),
        )

    driver._send = send  # type: ignore[method-assign]
    return driver


def test_a_refused_snapshot_weighting_is_kept_as_the_refusal(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_answering(
        {
            "type": "/problems/invalid-snapshot-weightings",
            "errors": [{"location": "objective[1]", "message": "at 2030-01-01T01:00:00"}],
        },
        tmp_path,
    )

    # Act
    driver.solve("acme", "baseline", "PyPSA", {})

    # Assert
    driver.confirm_solve_refused("objective[1]", "2030-01-01T01:00:00")


def test_another_422_fails_the_solve_with_its_problem_body(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_answering(
        {"type": "/problems/invalid-solve-params", "detail": "the solve params hold 1 problem"},
        tmp_path,
    )

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.solve("acme", "baseline", "PyPSA", {"solver_name": "nope"})

    # Assert
    assert "/problems/invalid-solve-params" in str(failed.value)


def test_a_refused_submission_leaves_no_instruction_for_the_next_run(tmp_path: Path) -> None:
    # Arrange
    solver_harness = tmp_path / "solver_harness"
    driver = _build_driver_answering(
        {"type": "/problems/invalid-solve-params", "detail": "the solve params hold 1 problem"},
        solver_harness,
    )
    driver.has_solver_solving_until_cancelled()

    # Act
    with pytest.raises(AssertionError):
        driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list(solver_harness.iterdir()) == []


def test_a_measure_with_a_missing_snapshot_fails_naming_the_measure(tmp_path: Path) -> None:
    # Arrange
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver._run = {"id": "run-1", "status": "succeeded"}

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        row = {"values": [1.0, None], "total": 1.0}
        return httpx.Response(
            httpx.codes.OK,
            json={"measures": [{"rows": [row]}]},
            request=httpx.Request(method, f"http://127.0.0.1:1/api{path}"),
        )

    driver._send = send  # type: ignore[method-assign]

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.confirm_measure("opex", "Generator", "gas", [1.0, 2.0])

    # Assert
    assert "opex of Generator 'gas' in every snapshot" in str(failed.value)
