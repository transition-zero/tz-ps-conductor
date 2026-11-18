import threading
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
    with pytest.raises(AssertionError) as failed:
        driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert "/problems/invalid-solve-params" in str(failed.value)
    assert list(solver_harness.iterdir()) == []


def test_a_submission_refused_for_its_snapshot_weightings_fails_naming_the_refusal(
    tmp_path: Path,
) -> None:
    # Arrange
    solver_harness = tmp_path / "solver_harness"
    driver = _build_driver_answering(
        {"type": "/problems/invalid-snapshot-weightings", "errors": []}, solver_harness
    )
    driver.has_solver_solving_until_cancelled()

    # Act
    with pytest.raises(AssertionError) as failed:
        driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert "/problems/invalid-snapshot-weightings" in str(failed.value)
    assert list(solver_harness.iterdir()) == []


def test_a_second_submission_reads_its_own_run(tmp_path: Path) -> None:
    # Arrange
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver._run = {"id": "run-1", "status": "succeeded"}

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if method == "POST":
            return httpx.Response(httpx.codes.ACCEPTED, json={"id": "run-2"}, request=request)
        return httpx.Response(
            httpx.codes.OK, json={"id": "run-2", "status": "cancelled"}, request=request
        )

    driver._send = send  # type: ignore[method-assign]

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    driver.confirm_cancelled()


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


def test_a_run_told_to_solve_until_cancelled_is_cancelled_once_its_solve_starts(
    tmp_path: Path,
) -> None:
    # Arrange
    claimed = tmp_path / "run-2.json"
    cancelled_after_claim: list[bool] = []
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver.has_solver_solving_until_cancelled()

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if path.endswith("/cancel"):
            cancelled_after_claim.append(claimed.exists())
        return httpx.Response(httpx.codes.ACCEPTED, json={"id": "run-2"}, request=request)

    driver._send = send  # type: ignore[method-assign]
    driver.submit("acme", "baseline", "PyPSA", {})
    threading.Timer(0.2, claimed.touch).start()

    # Act
    driver.cancel()

    # Assert
    assert cancelled_after_claim == [True]
