from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.acceptance.drivers.http.run import HttpRunDriver

_PROBLEM_JSON = "application/problem+json"
_NETWORK = "/projects/acme/networks/baseline"


def _read_network(request: httpx.Request) -> httpx.Response:
    return httpx.Response(httpx.codes.OK, json={"version_id": "v1"}, request=request)


def _build_driver_answering(problem: dict[str, Any], solver_harness: Path) -> HttpRunDriver:
    driver = HttpRunDriver("http://127.0.0.1:1/", solver_harness)

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        if method == "GET" and path == _NETWORK:
            return _read_network(httpx.Request(method, f"http://127.0.0.1:1/api{path}"))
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


def test_another_422_fails_the_next_check_with_its_problem_body(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_answering(
        {"type": "/problems/invalid-solve-params", "detail": "the solve params hold 1 problem"},
        tmp_path,
    )

    # Act
    driver.solve("acme", "baseline", "PyPSA", {"solver_name": "nope"})

    # Assert
    with pytest.raises(AssertionError, match="/problems/invalid-solve-params"):
        driver.confirm_succeeded()
    with pytest.raises(AssertionError, match="/problems/invalid-solve-params"):
        driver.confirm_solve_refused("objective[1]", "01:00")


def test_a_refused_submission_leaves_no_instruction_for_the_next_run(tmp_path: Path) -> None:
    # Arrange
    solver_harness = tmp_path / "solver_harness"
    driver = _build_driver_answering(
        {"type": "/problems/invalid-solve-params", "detail": "the solve params hold 1 problem"},
        solver_harness,
    )
    driver.has_solver_solving_until_cancelled()

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list(solver_harness.iterdir()) == []
    with pytest.raises(AssertionError, match="/problems/invalid-solve-params"):
        driver.confirm_succeeded()


def test_a_submission_refused_for_its_snapshot_weightings_fails_a_check_naming_the_refusal(
    tmp_path: Path,
) -> None:
    # Arrange
    solver_harness = tmp_path / "solver_harness"
    driver = _build_driver_answering(
        {"type": "/problems/invalid-snapshot-weightings", "errors": []}, solver_harness
    )
    driver.has_solver_solving_until_cancelled()

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert list(solver_harness.iterdir()) == []
    with pytest.raises(AssertionError, match="/problems/invalid-snapshot-weightings"):
        driver.confirm_succeeded()


def test_a_second_submission_reads_its_own_run(tmp_path: Path) -> None:
    # Arrange
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver._run = {"id": "run-1", "status": "succeeded"}

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if method == "POST":
            return httpx.Response(httpx.codes.ACCEPTED, json={"id": "run-2"}, request=request)
        if path != "/runs/run-2":
            return httpx.Response(httpx.codes.NOT_FOUND, request=request)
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


def _build_accepting_driver(solver_harness: Path, events: list[str]) -> HttpRunDriver:
    driver = HttpRunDriver("http://127.0.0.1:1/", solver_harness)

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        if method == "GET" and path == _NETWORK:
            return _read_network(request)
        if path.endswith("/cancel"):
            events.append("cancelled")
        return httpx.Response(httpx.codes.ACCEPTED, json={"id": "run-2"}, request=request)

    driver._send = send  # type: ignore[method-assign]
    return driver


def _claim_on_second_probe(events: list[str]) -> Any:
    def is_run_claimed(run_id: str) -> bool:
        claimed = any(event.startswith("unclaimed") for event in events)
        events.append(f"{'claimed' if claimed else 'unclaimed'} {run_id}")
        return claimed

    return is_run_claimed


def test_a_run_told_to_solve_until_cancelled_is_cancelled_once_its_solve_starts(
    tmp_path: Path,
) -> None:
    # Arrange
    events: list[str] = []
    driver = _build_accepting_driver(tmp_path, events)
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
    driver = _build_accepting_driver(tmp_path, events)
    driver._is_run_claimed = _claim_on_second_probe(events)  # type: ignore[method-assign]
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})
    driver.has_solver_reporting({("Generator", "gas", "p"): [7.0]})

    # Act
    driver.cancel()

    # Assert
    assert events == ["unclaimed run-2", "claimed run-2", "cancelled"]


def test_a_second_submission_does_not_replay_the_first_runs_instruction(tmp_path: Path) -> None:
    # Arrange
    driver = _build_accepting_driver(tmp_path, [])
    driver.has_solver_solving_until_cancelled()
    driver.submit("acme", "baseline", "PyPSA", {})
    (tmp_path / "next.json").rename(tmp_path / "run-2.json")

    # Act
    driver.submit("acme", "baseline", "PyPSA", {})

    # Assert
    assert not (tmp_path / "next.json").exists()


def _build_driver_calculating(answers: list[httpx.Response], solver_harness: Path) -> HttpRunDriver:
    driver = HttpRunDriver("http://127.0.0.1:1/", solver_harness)

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        answer = answers.pop(0)
        answer.request = httpx.Request(method, f"http://127.0.0.1:1/api{path}")
        return answer

    driver._send = send  # type: ignore[method-assign]
    return driver


def _build_refusal() -> httpx.Response:
    return httpx.Response(
        httpx.codes.CONFLICT,
        json={"type": "/problems/network-not-solved"},
        headers={"content-type": _PROBLEM_JSON},
    )


def _build_calculation() -> httpx.Response:
    return httpx.Response(httpx.codes.OK, json={"timesteps": ["t1"], "derived_values": []})


def test_a_calculation_after_a_refusal_is_not_taken_as_refused(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_calculating([_build_refusal(), _build_calculation()], tmp_path)
    driver.calculate_results_derived_values("acme", "baseline")

    # Act
    driver.calculate_results_derived_values("acme", "baseline")

    # Assert
    with pytest.raises(AssertionError, match="expected the derived values refused"):
        driver.confirm_calculation_refused_as_unsolved()


def test_a_refusal_after_a_calculation_leaves_no_values_to_check(tmp_path: Path) -> None:
    # Arrange
    driver = _build_driver_calculating([_build_calculation(), _build_refusal()], tmp_path)
    driver.calculate_results_derived_values("acme", "baseline")

    # Act
    driver.calculate_results_derived_values("acme", "baseline")

    # Assert
    with pytest.raises(AssertionError, match="expected derived values worked out"):
        driver.confirm_calculated_snapshots(["t1"])


def test_a_group_named_twice_fails_the_group_names_check(tmp_path: Path) -> None:
    # Arrange
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver._run = {"id": "run-1", "status": "succeeded"}

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        rows = [{"group": {"techs": "ccgt"}, "total": 1.0} for _ in range(2)]
        return httpx.Response(
            httpx.codes.OK,
            json={"measures": [{"rows": rows}]},
            request=httpx.Request(method, f"http://127.0.0.1:1/api{path}"),
        )

    driver._send = send  # type: ignore[method-assign]

    # Act and Assert
    with pytest.raises(AssertionError):
        driver.confirm_measure_group_names("opex", {}, "techs", ["ccgt"], over_time=False)


def test_a_run_that_saved_no_version_fails_the_saved_version_check(tmp_path: Path) -> None:
    # Arrange
    driver = HttpRunDriver("http://127.0.0.1:1/", tmp_path)
    driver._run = {"id": "run-1", "status": "failed", "output_version_id": None}
    driver._network_path = _NETWORK

    def send(method: str, path: str, **arguments: Any) -> httpx.Response:
        return httpx.Response(
            httpx.codes.OK,
            json={"status": "invalid", "metadata": {}},
            request=httpx.Request(method, f"http://127.0.0.1:1/api{path}"),
        )

    driver._send = send  # type: ignore[method-assign]

    # Act and Assert
    with pytest.raises(AssertionError, match="to save a version"):
        driver.confirm_saved_version_invalid()
