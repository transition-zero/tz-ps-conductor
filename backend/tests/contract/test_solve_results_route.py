from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import OBJECTIVE, FailureReason

from tests.acceptance.dsl.templates import (
    SINGLE_SNAPSHOT_COUPLED,
    SINGLE_SNAPSHOT_EXPANSION,
    BuiltTemplate,
)
from tests.support.api_client import (
    add_components,
    add_dispatch_components,
    build_client,
    build_client_on,
    build_component_bodies,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    patch,
    poll_until_terminal,
    post,
    store_dispatch_network,
)
from tests.support.stub_runner import (
    SolvedResult,
    build_input_reported_result,
    build_output_result,
    build_refusing_result,
    build_series_result,
    build_stub_runner,
    build_undeclared_type_result,
)

_BACKENDS = ["versioned", "unversioned"]


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


def _build_solved_client(
    stack: ExitStack, run_store: DurableRunStore, solved: SolvedResult
) -> TestClient:
    runner = build_stub_runner(run_store, solved)
    return build_client(stack, {get_runner_dependency: lambda: runner})


def _read_body(response: Response, status: int = 200) -> Any:
    assert response.status_code == status, response.text
    return response.json()


def _submit(client: TestClient, project: str = "acme", network: str = "baseline") -> str:
    response = post(client, f"{network_url(project, network)}/runs")
    run_id: str = _read_body(response, 202)["id"]
    return run_id


def _solve(client: TestClient, project: str = "acme", network: str = "baseline") -> Any:
    return poll_until_terminal(client, _submit(client, project, network)).json()


def _solve_successfully(client: TestClient) -> str:
    run = _solve(client)
    assert run["status"] == "succeeded", run
    run_id: str = run["id"]
    return run_id


def _read_run_results(client: TestClient, run_id: str) -> Any:
    return _read_body(get(client, f"/api/runs/{run_id}/results"))


def _store_template(client: TestClient, template: BuiltTemplate, timesteps: list[str]) -> None:
    _read_body(create_project(client), 201)
    _read_body(create_network(client, timesteps=timesteps), 201)
    created = add_components(client, build_component_bodies(template))
    assert [response.status_code for response in created] == [201] * len(created)


def _list_output_series(body: Any) -> list[list[Any]]:
    return [
        values
        for by_field in body["outputs"].values()
        for by_component in by_field.values()
        for values in by_component.values()
        if isinstance(values, list)
    ]


def _confirm_aligned(body: Any) -> None:
    series = _list_output_series(body)
    assert series, "nothing was reported, so an alignment check proves nothing"
    assert {len(values) for values in series} == {len(body["snapshots"])}, body


def test_an_empty_warehouse_solves_to_an_objective_and_per_component_outputs(
    stack: ExitStack,
) -> None:
    # Arrange
    client = build_client(stack)
    _read_body(create_project(client), 201)
    created = create_network(client)
    body = _read_body(created, 201)
    components = add_dispatch_components(client)

    # Act
    submitted = post(client, f"{network_url()}/runs")
    run_id = _read_body(submitted, 202)["id"]
    run = poll_until_terminal(client, run_id).json()
    results = _read_run_results(client, run_id)

    # Assert
    assert created.headers["Location"] == "/api/projects/acme/networks/baseline"
    assert (body["project"], body["framework"]) == ("acme", "pypsa"), body
    assert [response.status_code for response in components] == [201] * len(components)
    assert submitted.headers["Location"] == f"/api/runs/{run_id}"
    assert run["status"] == "succeeded", run
    assert results["objective"] == 1500.0
    assert results["snapshots"] == ["now"]
    assert results["outputs"]["generators"]["p"]["gas"] == [30.0]
    _confirm_aligned(results)


def test_a_capacity_expansion_run_reports_the_capacity_the_solver_chose(
    stack: ExitStack,
) -> None:
    # Arrange
    client = build_client(stack)
    _store_template(client, SINGLE_SNAPSHOT_EXPANSION, [])

    # Act
    results = _read_run_results(client, _solve_successfully(client))

    # Assert
    assert results["objective"] == 1800.0
    assert results["outputs"]["generators"]["p_nom_opt"]["gas"] == 30.0


def test_a_capacity_solved_over_two_snapshots_is_one_number_beside_the_series(
    stack: ExitStack,
) -> None:
    # Arrange
    client = build_client(stack)
    _store_template(client, SINGLE_SNAPSHOT_EXPANSION, ["now", "later"])

    # Act
    results = _read_run_results(client, _solve_successfully(client))
    network_results = _read_body(get(client, f"{network_url()}/results"))

    # Assert
    assert results["outputs"]["generators"]["p_nom_opt"]["gas"] == 30.0
    assert results["outputs"]["generators"]["p"]["gas"] == [30.0, 30.0]
    assert network_results["outputs"]["generators"]["p_nom_opt"]["gas"] == 30.0


def test_a_three_port_link_reports_the_flow_on_its_extra_port(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    _store_template(client, SINGLE_SNAPSHOT_COUPLED, [])

    # Act
    results = _read_run_results(client, _solve_successfully(client))

    # Assert
    assert results["objective"] == 1000.0
    assert results["outputs"]["links"]["p2"]["electrolyser"] == [-5.0]


def test_a_solved_series_reports_one_value_per_snapshot(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_series_result("gas"))
    store_dispatch_network(client)

    # Act
    results = _read_run_results(client, _solve(client)["id"])

    # Assert
    assert results["snapshots"] == ["now", "later"]
    assert results["outputs"]["generators"]["p"]["gas"] == [30.0, 20.0]
    _confirm_aligned(results)


def test_a_network_that_has_not_been_solved_reports_no_results(stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)
    store_dispatch_network(client)

    # Act
    body = _read_body(get(client, f"{network_url()}/results"), 409)

    # Assert
    assert body["type"] == "/problems/network-not-solved", body


@pytest.mark.parametrize("names_the_version", [False, True], ids=["current", "named-version"])
def test_a_solved_network_reports_its_results_naming_the_run_that_wrote_them(
    stack: ExitStack, run_store: DurableRunStore, names_the_version: bool
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_output_result("gas", "7"))
    store_dispatch_network(client)
    run = _solve(client)
    query = f"?version={run['output_version_id']}" if names_the_version else ""
    assert run["output_version_id"], run

    # Act
    results = _read_body(get(client, f"{network_url()}/results{query}"))

    # Assert
    assert results["authoring_run_id"] == run["id"], results
    assert results["outputs"]["generators"]["p"]["gas"] == [7.0]


def test_a_solved_network_reads_back_as_the_solve_without_naming_a_version(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_output_result("gas", "7"))
    store_dispatch_network(client)
    run = _solve(client)
    assert run["status"] == "succeeded", run

    # Act
    fetched = _read_body(get(client, network_url()))

    # Assert
    assert run["output_version_id"], run
    assert fetched["version_id"] == run["output_version_id"], (fetched, run)


def test_a_solved_network_reports_its_solve_s_metadata_when_listed_and_when_fetched(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_output_result("gas", "7"))
    store_dispatch_network(client)
    assert _solve(client)["status"] == "succeeded"

    # Act
    listed = _read_body(get(client, networks_url()))
    fetched = _read_body(get(client, network_url()))

    # Assert
    by_name = {item["name"]: item["metadata"] for item in listed["items"]}
    assert by_name["baseline"].get(OBJECTIVE) == 1500.0, by_name
    assert fetched["metadata"].get(OBJECTIVE) == 1500.0, fetched


@pytest.mark.parametrize(
    "solved",
    [build_output_result("gas", "NaN"), build_series_result("gas", (30.0, float("nan")))],
    ids=["value", "series-with-a-gap"],
)
def test_a_solved_value_that_is_not_a_finite_number_is_left_out_of_the_outputs(
    stack: ExitStack, run_store: DurableRunStore, solved: SolvedResult
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, solved)
    store_dispatch_network(client)

    # Act
    results = _read_run_results(client, _solve(client)["id"])

    # Assert
    generators = results["outputs"].get("generators", {})
    assert "gas" not in generators.get("p", {}), generators


def test_an_attribute_the_framework_calls_an_input_is_not_reported_as_a_result(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_input_reported_result("gas"))
    store_dispatch_network(client)

    # Act
    results = _read_run_results(client, _solve(client)["id"])

    # Assert
    generators = results["outputs"]["generators"]
    assert generators["p"]["gas"] == [30.0]
    assert "p_max_pu" not in generators, generators


def test_the_version_an_infeasible_run_authors_reports_that_it_was_infeasible(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    solved = build_refusing_result(FailureReason("infeasible"))
    client = _build_solved_client(stack, run_store, solved)
    store_dispatch_network(client)
    run = _solve(client)

    # Act
    version = _read_body(get(client, f"{network_url()}?version={run['output_version_id']}"))

    # Assert
    assert run["status"] == "failed", run
    assert (version["status"], version["metadata"]) == ("infeasible", {}), version


def test_a_component_of_a_type_the_framework_does_not_declare_is_left_out_of_the_outputs(
    stack: ExitStack, run_store: DurableRunStore
) -> None:
    # Arrange
    client = _build_solved_client(stack, run_store, build_undeclared_type_result("Widget"))
    store_dispatch_network(client)

    # Act
    results = _read_run_results(client, _solve(client)["id"])

    # Assert
    declared = _read_body(get(client, "/api/frameworks/pypsa/component-types"))
    outputs = results["outputs"]
    assert outputs, "nothing was reported, so naming only declared types proves nothing"
    # outputs are keyed by the plural, the spelling that addresses the collection.
    assert set(outputs) <= {entry["url_token"] for entry in declared["items"]}, outputs


@pytest.mark.parametrize("backend", _BACKENDS)
def test_a_deleted_network_s_run_answers_that_its_results_expired(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    store_dispatch_network(client)
    run_id = _solve_successfully(client)
    assert delete(client, network_url()).status_code == 204

    # Act
    body = _read_body(get(client, f"/api/runs/{run_id}/results"), 409)

    # Assert
    assert body["type"] == "/problems/results-expired", body


@pytest.mark.parametrize("backend", _BACKENDS)
def test_a_run_solved_before_a_rename_still_reports_its_results(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
    store_dispatch_network(client)
    run_id = _solve_successfully(client)
    _read_body(patch(client, "/api/projects/acme", {"name": "zenith"}))

    # Act
    results = _read_run_results(client, run_id)

    # Assert
    assert results["objective"] == 1500.0
    assert results["outputs"]["generators"]["p"]["gas"] == [30.0]
