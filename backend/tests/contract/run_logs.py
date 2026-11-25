from typing import Any

import httpx
import pytest
from tz_ps_testing.solver_harness import (
    SolveUntilCancelled,
    is_run_instruction_claimed,
    write_next_run_instruction,
)

from tests.acceptance.support.alias import Aliases
from tests.acceptance.support.server import ConductorServer
from tests.support.waits import wait_until

_PROBLEM_JSON = "application/problem+json"
_ENDED = {"succeeded", "failed", "cancelled"}
_WHOLE_LOG = 10_000


def _create_network(client: httpx.Client, aliases: Aliases, *, demand: float = 30.0) -> str:
    """A single-snapshot dispatch: generator "gas" of 100 MW against load "demand"."""
    project = aliases.alias("run-logs")
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    path = f"/projects/{project}/networks/baseline"
    body = {"name": "baseline", "framework": "PyPSA", "timesteps": ["now"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    operations: list[dict[str, Any]] = [
        {"op": "create", "type": "buses", "name": "zone_1"},
        {
            "op": "create",
            "type": "generators",
            "name": "gas",
            "body": {"bus": "zone_1", "p_nom": 100.0, "marginal_cost": 50.0},
        },
        {
            "op": "create",
            "type": "loads",
            "name": "demand",
            "body": {"bus": "zone_1", "p_set": demand},
        },
    ]
    response = client.post(f"{path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return path


def _submit(client: httpx.Client, path: str) -> str:
    response = client.post(f"{path}/runs", json={})
    assert response.status_code == httpx.codes.ACCEPTED, response.text
    run_id: str = response.json()["id"]
    return run_id


def _wait_until_ended(client: httpx.Client, run_id: str) -> dict[str, Any]:
    """Every run a test submits must end before the test does: the worker server's solver
    harness binds the next instruction to the next run it meets."""
    ended: dict[str, Any] = {}

    def has_ended() -> bool:
        response = client.get(f"/runs/{run_id}")
        assert response.status_code == httpx.codes.OK, response.text
        ended.update(response.json())
        return ended["status"] in _ENDED

    wait_until(has_ended, f"the run {run_id!r}")
    return ended


def _solve(client: httpx.Client, aliases: Aliases, *, demand: float = 30.0) -> str:
    run_id = _submit(client, _create_network(client, aliases, demand=demand))
    _wait_until_ended(client, run_id)
    return run_id


def _read_log(client: httpx.Client, run_id: str, **query: int) -> dict[str, Any]:
    response = client.get(f"/runs/{run_id}/log", params=query)
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"] == "application/json"
    page: dict[str, Any] = response.json()
    return page


def _list_texts(page: dict[str, Any]) -> list[tuple[str, str]]:
    return [(line["source"], line["text"]) for line in page["lines"]]


@pytest.fixture
def solved_run(client: httpx.Client, aliases: Aliases) -> str:
    """A run that succeeded, whose log holds more than two lines."""
    run_id = _solve(client, aliases)
    whole = _read_log(client, run_id, limit=_WHOLE_LOG)
    assert len(whole["lines"]) > 2, whole
    return run_id


def test_the_log_of_a_run_that_does_not_exist_is_404_run_not_found(client: httpx.Client) -> None:
    # Act
    response = client.get("/runs/does-not-exist/log")

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == "/problems/run-not-found"


@pytest.mark.parametrize(
    "query",
    [{"limit": 0}, {"limit": 10_001}, {"after": -1}],
    ids=["limit=0", "limit=10001", "after=-1"],
)
def test_a_log_page_outside_its_bounds_is_422_validation_failed(
    client: httpx.Client, solved_run: str, query: dict[str, int]
) -> None:
    # Act
    response = client.get(f"/runs/{solved_run}/log", params=query)

    # Assert
    assert response.status_code == httpx.codes.UNPROCESSABLE_ENTITY, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == "/problems/validation-failed"


def test_the_log_of_a_run_that_succeeded_holds_ordered_lines_from_the_solver_and_is_complete(
    client: httpx.Client, solved_run: str
) -> None:
    # Act
    page = _read_log(client, solved_run, limit=_WHOLE_LOG)

    # Assert
    sequence = [line["seq"] for line in page["lines"]]
    assert sequence == sorted(set(sequence)), page
    assert any(line["source"] == "solver" for line in page["lines"]), page
    assert page["complete"] is True, page
    assert page["next_after"] == sequence[-1], page
    assert page["attempt"]["attempt"] == 1, page


def test_without_a_cursor_the_log_answers_its_last_lines(
    client: httpx.Client, solved_run: str
) -> None:
    # Arrange
    whole = _read_log(client, solved_run, limit=_WHOLE_LOG)

    # Act
    page = _read_log(client, solved_run, limit=2)

    # Assert
    assert _list_texts(page) == _list_texts(whole)[-2:], page


def test_the_cursor_returns_only_the_lines_after_it(client: httpx.Client, solved_run: str) -> None:
    # Arrange
    whole = _read_log(client, solved_run, limit=_WHOLE_LOG)
    first = _read_log(client, solved_run, after=0, limit=2)

    # Act
    rest = _read_log(client, solved_run, after=first["next_after"], limit=_WHOLE_LOG)

    # Assert
    assert _list_texts(first) == _list_texts(whole)[:2], first
    assert first["next_after"] == first["lines"][-1]["seq"], first
    assert _list_texts(rest) == _list_texts(whole)[2:], rest
    assert rest["next_after"] == rest["lines"][-1]["seq"], rest


def test_a_cursor_with_nothing_after_it_answers_no_line_and_keeps_its_place(
    client: httpx.Client, solved_run: str
) -> None:
    # Arrange
    whole = _read_log(client, solved_run, limit=_WHOLE_LOG)

    # Act
    page = _read_log(client, solved_run, after=whole["next_after"])

    # Assert
    assert page["lines"] == [], page
    assert page["next_after"] == whole["next_after"], page


def test_an_ended_runs_log_is_complete_only_once_a_page_is_not_full(
    client: httpx.Client, solved_run: str
) -> None:
    # Arrange
    whole = _read_log(client, solved_run, limit=_WHOLE_LOG)
    after = 0
    pages = [_read_log(client, solved_run, after=after, limit=2)]

    # Act
    while len(pages[-1]["lines"]) == 2:
        assert pages[-1]["next_after"] > after, pages
        after = pages[-1]["next_after"]
        pages.append(_read_log(client, solved_run, after=after, limit=2))

    # Assert
    assert [page["complete"] for page in pages] == [False] * (len(pages) - 1) + [True], pages
    read = [line for page in pages for line in _list_texts(page)]
    assert read == _list_texts(whole), pages


def test_the_log_of_a_run_that_failed_keeps_the_solvers_lines_and_is_complete(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    run_id = _solve(client, aliases, demand=300.0)
    assert _wait_until_ended(client, run_id)["status"] == "failed"

    # Act
    page = _read_log(client, run_id, limit=_WHOLE_LOG)

    # Assert
    assert any(
        line["source"] == "solver" and "Infeasible" in line["text"] for line in page["lines"]
    ), page
    assert page["complete"] is True, page


def test_the_log_of_a_cancelled_run_is_complete(
    client: httpx.Client, aliases: Aliases, conductor_server: ConductorServer
) -> None:
    # Arrange
    path = _create_network(client, aliases)
    write_next_run_instruction(conductor_server.solver_harness, SolveUntilCancelled())
    run_id: str | None = None
    try:
        run_id = _submit(client, path)
        wait_until(
            lambda: is_run_instruction_claimed(conductor_server.solver_harness, run_id),
            f"the solver to start the run {run_id!r}",
        )
    finally:
        write_next_run_instruction(conductor_server.solver_harness, None)
        if run_id is not None:
            cancelled = client.post(f"/runs/{run_id}/cancel")
            _wait_until_ended(client, run_id)

    # Act
    page = _read_log(client, run_id)

    # Assert
    assert cancelled.status_code == httpx.codes.ACCEPTED, cancelled.text
    assert page["complete"] is True, page
