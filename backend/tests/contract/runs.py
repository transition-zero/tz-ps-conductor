from dataclasses import dataclass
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


@dataclass(frozen=True)
class _Network:
    """A single-snapshot dispatch: generator "gas" of 100 MW at a marginal cost of 50, and
    load "demand" on bus "zone_1"."""

    client: httpx.Client
    project: str
    name: str

    @property
    def path(self) -> str:
        return f"/projects/{self.project}/networks/{self.name}"

    def submit(
        self, body: dict[str, Any] | None = None, *, key: str | None = None
    ) -> httpx.Response:
        headers = {} if key is None else {"Idempotency-Key": key}
        return self.client.post(f"{self.path}/runs", json=body or {}, headers=headers)

    def list_runs(self) -> dict[str, Any]:
        response = self.client.get("/runs", params={"project": self.project, "network": self.name})
        assert response.status_code == httpx.codes.OK, response.text
        listing: dict[str, Any] = response.json()
        return listing


def _create_network(
    client: httpx.Client, project: str, name: str, *, demand: float = 30.0
) -> _Network:
    body = {"name": name, "framework": "PyPSA", "timesteps": ["now"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    network = _Network(client, project, name)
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
    response = client.post(f"{network.path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    return network


def _create_project(client: httpx.Client, aliases: Aliases, name: str = "runs") -> str:
    project = aliases.alias(name)
    response = client.post("/projects", json={"name": project})
    assert response.status_code == httpx.codes.CREATED, response.text
    return project


@pytest.fixture
def network(client: httpx.Client, aliases: Aliases) -> _Network:
    return _create_network(client, _create_project(client, aliases), "baseline")


def _accept(response: httpx.Response) -> str:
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


def _assert_problem(response: httpx.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}", problem
    return problem


def test_a_submission_answers_202_json_and_a_location_that_reads_the_run(
    network: _Network,
) -> None:
    # Arrange
    version_id = network.client.get(network.path).json()["version_id"]
    expected = {"project": network.project, "name": network.name, "version_id": version_id}

    # Act
    response = network.submit()
    run_id = _accept(response)
    _wait_until_ended(network.client, run_id)
    followed = network.client.get(network.client.base_url.join(response.headers["location"]))

    # Assert
    assert response.headers["content-type"] == "application/json"
    assert response.json()["network"] == expected
    assert followed.status_code == httpx.codes.OK, followed.text
    assert followed.headers["content-type"] == "application/json"
    assert followed.json()["id"] == run_id
    assert followed.json()["network"] == expected


def test_a_run_is_listed_with_the_method_it_reads(network: _Network) -> None:
    # Arrange
    run_id = _accept(network.submit())
    _wait_until_ended(network.client, run_id)

    # Act
    listing = network.list_runs()

    # Assert
    assert [(run["id"], run["method"]) for run in listing["items"]] == [(run_id, "optimize")]


def test_a_method_the_framework_does_not_declare_is_422_unknown_method_and_lists_no_run(
    network: _Network,
) -> None:
    # Act
    response = network.submit({"method": "plan"})

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "unknown-method")
    assert network.list_runs()["items"] == []


def test_a_run_of_a_project_that_does_not_exist_is_404_with_its_title_and_detail(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = aliases.alias("ghost")

    # Act
    response = client.post(f"/projects/{project}/networks/baseline/runs", json={})

    # Assert
    problem = _assert_problem(response, httpx.codes.NOT_FOUND, "project-not-found")
    assert problem["title"] == "Project not found"
    assert problem["detail"] == f"no project '{project}'"


def test_a_run_of_a_network_the_project_does_not_hold_is_404_with_its_title(
    network: _Network,
) -> None:
    # Act
    response = network.client.post(f"/projects/{network.project}/networks/absent/runs", json={})

    # Assert
    problem = _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
    assert problem["title"] == "Network not found"


def test_an_unknown_run_is_404_run_not_found_naming_it(client: httpx.Client) -> None:
    # Act
    response = client.get("/runs/does-not-exist")

    # Assert
    problem = _assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")
    assert problem["detail"] == "no run with id 'does-not-exist'"


def test_the_results_of_an_unknown_run_are_404_run_not_found(client: httpx.Client) -> None:
    # Act
    response = client.get("/runs/does-not-exist/results")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")


@pytest.mark.parametrize("demand", [30.0, 300.0], ids=["succeeded", "failed"])
def test_a_run_is_listed_as_it_reads(client: httpx.Client, aliases: Aliases, demand: float) -> None:
    # Arrange
    network = _create_network(client, _create_project(client, aliases), "baseline", demand=demand)
    run = _wait_until_ended(client, _accept(network.submit()))

    # Act
    listing = network.list_runs()

    # Assert
    assert listing["items"] == [run]


def test_the_results_of_a_failed_run_are_409_run_unfinished(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    network = _create_network(client, _create_project(client, aliases), "baseline", demand=300.0)
    run = _wait_until_ended(client, _accept(network.submit()))
    assert run["status"] == "failed", run

    # Act
    response = client.get(f"/runs/{run['id']}/results")

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "run-unfinished")


def test_the_results_of_a_run_that_changes_inputs_are_409_naming_its_method(
    network: _Network,
) -> None:
    # Arrange
    _wait_until_ended(network.client, _accept(network.submit()))
    run_id = _accept(network.submit({"method": "fix_optimal_dispatch"}))
    _wait_until_ended(network.client, run_id)

    # Act
    response = network.client.get(f"/runs/{run_id}/results")

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "run-wrote-no-results")
    assert problem["detail"] == (
        f"run '{run_id}' ran method 'fix_optimal_dispatch', which changes inputs and writes "
        "no results"
    )
    assert network.client.get(network.path).json()["results_run_id"] is None


def test_a_replayed_key_answers_202_json_naming_the_run_network_and_location_of_the_first(
    network: _Network, aliases: Aliases, conductor_server: ConductorServer
) -> None:
    # Arrange: held solving, so the network still holds the version the replay names
    key = aliases.alias("retry-me")
    run_id: str | None = None
    try:
        write_next_run_instruction(conductor_server.solver_harness, SolveUntilCancelled())
        first = network.submit(key=key)
        run_id = _accept(first)
        wait_until(
            lambda: is_run_instruction_claimed(conductor_server.solver_harness, run_id),
            f"the solver to start the run {run_id!r}",
        )

        # Act
        second = network.submit(key=key)
        listing = network.list_runs()
    finally:
        write_next_run_instruction(conductor_server.solver_harness, None)
        if run_id is not None:
            cancelled = network.client.post(f"/runs/{run_id}/cancel")
            _wait_until_ended(network.client, run_id)

    # Assert
    assert second.status_code == httpx.codes.ACCEPTED, second.text
    assert second.headers["content-type"] == "application/json"
    assert second.json()["id"] == run_id
    assert second.json()["network"] == first.json()["network"]
    assert second.headers["location"] == first.headers["location"]
    assert [run["id"] for run in listing["items"]] == [run_id]
    assert cancelled.status_code == httpx.codes.ACCEPTED, cancelled.text


def test_submissions_with_no_key_list_a_run_each(network: _Network) -> None:
    # Arrange
    for _ in range(2):
        _wait_until_ended(network.client, _accept(network.submit()))

    # Act
    listing = network.list_runs()

    # Assert
    assert (len(listing["items"]), listing["total"]) == (2, 2), listing


def test_a_key_reused_for_another_network_is_409_idempotency_conflict(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = _create_project(client, aliases)
    baseline = _create_network(client, project, "baseline")
    expansion = _create_network(client, project, "expansion")
    key = aliases.alias("retry-me")
    _wait_until_ended(client, _accept(baseline.submit(key=key)))

    # Act
    response = expansion.submit(key=key)

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "idempotency-conflict")


def test_a_blank_key_is_422_validation_failed_and_lists_no_run(network: _Network) -> None:
    # Act
    response = network.submit(key="")

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert network.list_runs()["items"] == []


def test_a_submission_answers_its_solve_params_and_is_listed_with_them(
    network: _Network,
) -> None:
    # Arrange
    params = {"algorithm": "ipm", "threads": 8, "crossover": True}

    # Act
    response = network.submit({"solve_params": params})
    run_id = _accept(response)
    _wait_until_ended(network.client, run_id)
    listing = network.list_runs()

    # Assert
    assert response.json()["solve_params"] == params
    assert [run["solve_params"] for run in listing["items"]] == [params]


@pytest.mark.parametrize(
    ("params", "locations"),
    [
        ({"solver": "no-such-solver"}, ["solver"]),
        ({"solver_options": {"presolve": []}}, ["solver_options.presolve"]),
        (
            {"solver_options": {"write_solution_to_file": True, "solution_file": "/tmp/x.txt"}},
            ["solver_options.solution_file", "solver_options.write_solution_to_file"],
        ),
    ],
    ids=["an option", "an option inside another", "a raw option that writes to disk"],
)
def test_a_refused_solve_param_is_422_located_in_the_body_and_lists_no_run(
    network: _Network, params: dict[str, Any], locations: list[str]
) -> None:
    # Act
    response = network.submit({"solve_params": params})

    # Assert
    problem = _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-solve-params")
    found = [error["location"] for error in problem["errors"]]
    assert found == [f"body.solve_params.{location}" for location in locations]
    assert network.list_runs()["items"] == []


def _list_run_ids(client: httpx.Client, **params: str | int) -> tuple[list[str], dict[str, Any]]:
    response = client.get("/runs", params=params)
    assert response.status_code == httpx.codes.OK, response.text
    listing: dict[str, Any] = response.json()
    return [run["id"] for run in listing["items"]], listing


def _solve(network: _Network) -> str:
    run_id = _accept(network.submit())
    _wait_until_ended(network.client, run_id)
    return run_id


@pytest.fixture
def two_projects(client: httpx.Client, aliases: Aliases) -> tuple[_Network, _Network, _Network]:
    """``baseline`` and ``other`` of one project, and a ``baseline`` of another, so a filter
    that dropped the project would list the other project's runs too."""
    acme = _create_project(client, aliases, "acme")
    beta = _create_project(client, aliases, "beta")
    return (
        _create_network(client, acme, "baseline"),
        _create_network(client, acme, "other"),
        _create_network(client, beta, "baseline"),
    )


def test_a_networks_runs_are_listed_newest_first_and_no_other_networks(
    client: httpx.Client, two_projects: tuple[_Network, _Network, _Network]
) -> None:
    # Arrange
    baseline, other, elsewhere = two_projects
    first = _solve(baseline)
    _solve(elsewhere)
    _solve(other)
    second = _solve(baseline)

    # Act
    listed, _ = _list_run_ids(client, project=baseline.project, network=baseline.name)

    # Assert
    assert listed == [second, first]


def test_the_total_counts_the_filtered_runs_across_every_page(
    client: httpx.Client, two_projects: tuple[_Network, _Network, _Network]
) -> None:
    # Arrange
    baseline, _, elsewhere = two_projects
    _solve(baseline)
    second = _solve(baseline)
    _solve(elsewhere)
    _solve(baseline)

    # Act
    listed, listing = _list_run_ids(
        client, project=baseline.project, network=baseline.name, limit=1, offset=1
    )

    # Assert
    assert listed == [second]
    assert (listing["total"], listing["limit"], listing["offset"]) == (3, 1, 1)


def test_a_projects_runs_are_listed_across_its_networks(
    client: httpx.Client, two_projects: tuple[_Network, _Network, _Network]
) -> None:
    # Arrange
    baseline, other, elsewhere = two_projects
    first = _solve(baseline)
    _solve(elsewhere)
    second = _solve(other)

    # Act
    listed, _ = _list_run_ids(client, project=baseline.project)

    # Assert
    assert listed == [second, first]


def test_the_unassigned_projects_runs_are_listed_as_unassigned(
    client: httpx.Client, aliases: Aliases, network: _Network
) -> None:
    # Arrange: the worker server's other tests may hold unassigned runs, so the check is
    # on the newest run alone
    unassigned = _create_network(client, "_unassigned", aliases.alias("baseline"))
    run_id = _solve(unassigned)
    assigned = _solve(network)

    # Act
    listed, _ = _list_run_ids(client, project="_unassigned")

    # Assert
    assert listed[0] == run_id
    assert assigned not in listed


def test_with_no_filter_every_run_is_listed_a_page_at_a_time(
    client: httpx.Client, two_projects: tuple[_Network, _Network, _Network]
) -> None:
    # Arrange: the worker server holds the runs of earlier tests too, and these are the
    # newest
    baseline, _, elsewhere = two_projects
    first = _solve(baseline)
    second = _solve(elsewhere)

    # Act
    listed, listing = _list_run_ids(client)

    # Assert
    assert listed[:2] == [second, first]
    assert (listing["limit"], listing["offset"]) == (50, 0)
    assert listing["total"] >= 2


def test_a_network_named_with_no_project_is_422_validation_failed(client: httpx.Client) -> None:
    # Act
    response = client.get("/runs", params={"network": "baseline"})

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


@pytest.mark.parametrize("query", [{"limit": 0}, {"limit": 201}, {"offset": -1}])
def test_a_run_paging_query_outside_its_bounds_is_422_validation_failed(
    client: httpx.Client, query: dict[str, int]
) -> None:
    # Act
    response = client.get("/runs", params=query)

    # Assert
    _assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def _hold_solving(network: _Network, conductor_server: ConductorServer, **submission: Any) -> str:
    """A run the solver harness keeps solving until it is cancelled. The caller must cancel
    it before the test ends."""
    write_next_run_instruction(conductor_server.solver_harness, SolveUntilCancelled())
    run_id: str | None = None
    try:
        run_id = _accept(network.submit(**submission))
        wait_until(
            lambda: is_run_instruction_claimed(conductor_server.solver_harness, run_id),
            f"the solver to start the run {run_id!r}",
        )
    except BaseException:
        # An unclaimed instruction would hold the next run this worker's server starts.
        write_next_run_instruction(conductor_server.solver_harness, None)
        if run_id is not None:
            network.client.post(f"/runs/{run_id}/cancel")
        raise
    return run_id


def _assert_reads_cancelled(run: dict[str, Any]) -> None:
    assert (run["status"], run["failure_reason"], run["error"]) == ("cancelled", None, None), run


def test_a_cancel_of_a_running_run_answers_202_json_reading_cancelled(
    network: _Network, conductor_server: ConductorServer
) -> None:
    # Arrange
    run_id = _hold_solving(network, conductor_server)

    # Act
    response = network.client.post(f"/runs/{run_id}/cancel")
    _wait_until_ended(network.client, run_id)

    # Assert
    assert response.status_code == httpx.codes.ACCEPTED, response.text
    assert response.headers["content-type"] == "application/json"
    assert response.json()["id"] == run_id
    _assert_reads_cancelled(response.json())


def test_a_second_cancel_answers_202_reading_cancelled(
    network: _Network, conductor_server: ConductorServer
) -> None:
    # Arrange
    run_id = _hold_solving(network, conductor_server)
    first = network.client.post(f"/runs/{run_id}/cancel")
    _wait_until_ended(network.client, run_id)

    # Act
    second = network.client.post(f"/runs/{run_id}/cancel")

    # Assert
    assert first.status_code == httpx.codes.ACCEPTED, first.text
    assert second.status_code == httpx.codes.ACCEPTED, second.text
    _assert_reads_cancelled(second.json())


def test_the_results_of_a_cancelled_run_are_409_run_cancelled(
    network: _Network, conductor_server: ConductorServer
) -> None:
    # Arrange
    run_id = _hold_solving(network, conductor_server)
    network.client.post(f"/runs/{run_id}/cancel")
    _wait_until_ended(network.client, run_id)

    # Act
    response = network.client.get(f"/runs/{run_id}/results")

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "run-cancelled")


def test_a_cancel_of_a_finished_run_is_409_run_finished_and_its_results_stay_readable(
    network: _Network,
) -> None:
    # Arrange
    run_id = _solve(network)

    # Act
    response = network.client.post(f"/runs/{run_id}/cancel")

    # Assert
    _assert_problem(response, httpx.codes.CONFLICT, "run-finished")
    results = network.client.get(f"/runs/{run_id}/results")
    assert results.status_code == httpx.codes.OK, results.text


def test_a_cancel_of_an_unknown_run_is_404_run_not_found(client: httpx.Client) -> None:
    # Act
    response = client.post("/runs/does-not-exist/cancel")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")


def test_a_key_replayed_after_its_run_was_cancelled_answers_that_run_and_lists_one_run(
    network: _Network, aliases: Aliases, conductor_server: ConductorServer
) -> None:
    # Arrange
    key = aliases.alias("nightly")
    run_id = _hold_solving(network, conductor_server, key=key)
    network.client.post(f"/runs/{run_id}/cancel")
    _wait_until_ended(network.client, run_id)

    # Act
    replay = network.submit(key=key)

    # Assert
    assert replay.status_code == httpx.codes.ACCEPTED, replay.text
    assert replay.json()["id"] == run_id
    _assert_reads_cancelled(replay.json())
    assert [run["id"] for run in network.list_runs()["items"]] == [run_id]


@pytest.mark.parametrize("method", ["fix_optimal_capacities", "fix_optimal_dispatch"])
def test_a_method_that_needs_results_is_409_method_not_applicable_naming_it_and_lists_no_run(
    network: _Network, method: str
) -> None:
    # Act
    response = network.submit({"method": method})

    # Assert
    problem = _assert_problem(response, httpx.codes.CONFLICT, "method-not-applicable")
    assert (problem["method"], problem["reason"]) == (method, "has_results")
    assert network.list_runs()["items"] == []


def test_a_power_flow_that_does_not_converge_at_a_timestep_is_listed_with_its_warning(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    network = _create_grid(client, _create_project(client, aliases), "grid")
    run_id = _accept(network.submit({"method": "pf"}))
    ended = _wait_until_ended(client, run_id)

    # Act
    listing = network.list_runs()

    # Assert
    assert ended["status"] == "succeeded", ended
    [listed] = listing["items"]
    assert listed["id"] == run_id
    assert [warning["type"] for warning in listed["warnings"]] == ["pf-not-converged"], listed
    assert listed["warnings"] == ended["warnings"]


def _create_grid(client: httpx.Client, project: str, name: str) -> _Network:
    """Two buses joined by a line, with a load at "t1" that the line cannot carry at any
    voltage, so the power flow does not converge there."""
    body = {"name": name, "framework": "PyPSA", "timesteps": ["t0", "t1", "t2"]}
    response = client.post(f"/projects/{project}/networks", json=body)
    assert response.status_code == httpx.codes.CREATED, response.text
    network = _Network(client, project, name)
    operations: list[dict[str, Any]] = [
        {"op": "create", "type": "buses", "name": "b0", "body": {"v_nom": 110.0}},
        {"op": "create", "type": "buses", "name": "b1", "body": {"v_nom": 110.0}},
        {
            "op": "create",
            "type": "lines",
            "name": "l",
            "body": {"bus0": "b0", "bus1": "b1", "x": 10.0, "r": 1.0, "s_nom": 100.0},
        },
        {
            "op": "create",
            "type": "generators",
            "name": "slack",
            "body": {"bus": "b0", "p_nom": 10000.0},
        },
        {"op": "create", "type": "loads", "name": "demand", "body": {"bus": "b1"}},
    ]
    response = client.post(f"{network.path}/components:batch", json={"operations": operations})
    assert response.status_code == httpx.codes.OK, response.text
    series = {"loads": {"p_set": {"demand": [50.0, 5000.0, 50.0]}}}
    response = client.patch(f"{network.path}/series", json=series)
    assert response.status_code == httpx.codes.OK, response.text
    return network


@pytest.mark.parametrize("is_solved", [False, True], ids=["unsolved", "solved"])
def test_the_methods_of_a_network_name_its_latest_version_and_say_which_can_run(
    network: _Network, is_solved: bool
) -> None:
    # Arrange
    if is_solved:
        _solve(network)
    latest = network.client.get(network.path).json()["version_id"]

    # Act
    response = network.client.get(f"{network.path}/methods")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"] == "application/json"
    assert response.headers["etag"] == f'"{latest}"'
    body = response.json()
    assert body["version_id"] == latest
    methods = {method["name"]: method for method in body["items"]}
    assert all(method["detail"] for method in methods.values()), methods
    assert (methods["optimize"]["is_available"], methods["optimize"]["reason"]) == (True, None)
    fix = methods["fix_optimal_dispatch"]
    expected = (True, None) if is_solved else (False, "has_results")
    assert (fix["is_available"], fix["reason"]) == expected, fix


def test_the_methods_of_a_network_that_is_not_stored_are_404_network_not_found(
    network: _Network,
) -> None:
    # Act
    response = network.client.get(f"/projects/{network.project}/networks/absent/methods")

    # Assert
    _assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
