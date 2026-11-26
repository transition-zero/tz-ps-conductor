from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import StorageConfig, build_solved_network_writer
from tz_ps_ports import NetworkHandover
from tz_ps_runner import HandoverSpace, LocalProcessSolver

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate
from tests.support.api_client import (
    add_components,
    build_client_on,
    build_component_bodies,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_config, get_object_store, get_runner
from tz_ps_conductor.measures_backfill import MeasuresBackfill

_PROBLEM_JSON = "application/problem+json"
_MEASURES = [
    "optimal_capacity",
    "installed_capacity",
    "optimal_energy_capacity",
    "installed_energy_capacity",
    "supply",
    "withdrawal",
    "capex",
    "opex",
    "start_up_opex",
    "shut_down_opex",
    "revenue",
    "congestion_rent",
    "load_weighted_price",
]
_OUT_OF_MEMORY = "the solve process ran out of memory"


def _build_client(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch, storage: dict[str, object]
) -> TestClient:
    client = build_client_on(stack, monkeypatch, storage)
    assert create_project(client).status_code == 201
    created = create_network(client, timesteps=["t0", "t1"])
    assert created.status_code == 201, created.text
    template = TEMPLATES["two-bus"]
    assert isinstance(template, BuiltTemplate)
    added = add_components(client, build_component_bodies(template))
    assert all(response.status_code == 201 for response in added), [
        response.text for response in added
    ]
    return client


def _solve(client: TestClient) -> str:
    run_id: str = post(client, f"{network_url()}/runs").json()["id"]
    finished = poll_until_terminal(client, run_id)
    assert finished.json()["status"] == "succeeded", finished.json()
    return run_id


@pytest.fixture
def versioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield _build_client(stack, monkeypatch, storage_by_backend["versioned"])


@pytest.fixture
def run_without_measures(versioned_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> str:
    """A run whose output handover names no run values object, as every one did before
    measures. The backfill the server queued at start-up listed no run, so it stays so."""
    build_output_handover = HandoverSpace.build_output_handover

    def build_without_run_values(
        space: HandoverSpace, job_id: str, attempt: int
    ) -> NetworkHandover:
        record = build_output_handover(space, job_id, attempt).as_record()
        return space.build_handover_from_record(record.model_copy(update={"run_values": None}))

    with monkeypatch.context() as patched:
        patched.setattr(HandoverSpace, "build_output_handover", build_without_run_values)
        return _solve(versioned_client)


def _build_backfill() -> MeasuresBackfill:
    runner = get_runner()
    handovers = HandoverSpace(
        get_object_store(), build_solved_network_writer(get_config(StorageConfig))
    )
    return MeasuresBackfill(runner, runner.solvers, handovers)


def _fail_backfill(run_id: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(solver: LocalProcessSolver, request: object) -> None:
        raise RuntimeError(_OUT_OF_MEMORY)

    with monkeypatch.context() as patched:
        patched.setattr(LocalProcessSolver, "write_measures", fail)
        written = _build_backfill().write_missing_measures(run_id)
    assert written.failure is not None, written


def _publish_after_the_next_read(run_id: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """The backfill writes the run's measures just after the next read of the results, the
    window in which a reader could report a measure as done without its rows."""
    runner = get_runner()
    backfill = _build_backfill()
    read_run_values = type(runner).read_run_values
    calculate_derived_values = Project.calculate_derived_values
    published: list[bool] = []

    def publish_once() -> None:
        if not published:
            published.append(True)
            assert backfill.write_missing_measures(run_id).failure is None

    def read_then_publish(self: Any, *args: Any, **kwargs: Any) -> Any:
        result = read_run_values(self, *args, **kwargs)
        publish_once()
        return result

    def calculate_then_publish(self: Any, *args: Any, **kwargs: Any) -> Any:
        result = calculate_derived_values(self, *args, **kwargs)
        publish_once()
        return result

    monkeypatch.setattr(type(runner), "read_run_values", read_then_publish)
    monkeypatch.setattr(Project, "calculate_derived_values", calculate_then_publish)


def _read(client: TestClient, run_id: str, read: str) -> dict[str, Any]:
    if read == "measures":
        response = post(client, f"/api/runs/{run_id}/measures:query", {})
    else:
        response = get(client, f"/api/runs/{run_id}/derived-values")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_a_grouped_query_sums_the_component_rows_on_an_unversioned_warehouse(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    with ExitStack() as stack:
        # Arrange
        client = _build_client(stack, monkeypatch, storage_by_backend["unversioned"])
        run_id = _solve(client)

        # Act
        response = post(
            client,
            f"/api/runs/{run_id}/measures:query",
            {
                "measures": ["supply"],
                "group_by": ["carrier", "bus"],
                "filters": {"carrier": ["gas"]},
            },
        )

    # Assert
    assert response.status_code == 200, response.text
    (supply,) = response.json()["measures"]
    totals = {
        (row["group"]["carrier"], row["group"]["bus"]): row["total"] for row in supply["rows"]
    }
    assert totals == {("gas", "north"): pytest.approx(40.0), ("gas", "south"): pytest.approx(0.0)}


def test_the_measures_of_a_run_an_unversioned_warehouse_replaced_are_409_results_expired(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    with ExitStack() as stack:
        # Arrange
        client = _build_client(stack, monkeypatch, storage_by_backend["unversioned"])
        run_id = _solve(client)
        replaced = put(
            client,
            f"{network_url()}/derived-values",
            {"derived_values": [{"name": "total", "expression": "sum(Generator.p)"}]},
        )
        assert replaced.status_code == 200, replaced.text

        # Act
        response = post(client, f"/api/runs/{run_id}/measures:query", {})

    # Assert
    assert response.status_code == 409, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    assert response.json()["type"] == "/problems/results-expired"


@pytest.mark.parametrize("read", ["measures", "derived values"])
def test_a_run_solved_before_measures_names_every_measure_as_still_being_computed(
    versioned_client: TestClient, run_without_measures: str, read: str
) -> None:
    # Act
    body = _read(versioned_client, run_without_measures, read)

    # Assert
    assert body["measures_computing"] == _MEASURES


def test_a_measure_still_being_computed_has_no_rows(
    versioned_client: TestClient, run_without_measures: str
) -> None:
    # Act
    response = post(
        versioned_client,
        f"/api/runs/{run_without_measures}/measures:query",
        {"measures": ["supply"]},
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["measures"][0]["rows"] == []


@pytest.mark.parametrize("read", ["measures", "derived values"])
def test_a_run_whose_backfill_failed_names_each_measure_unavailable_and_why(
    versioned_client: TestClient,
    run_without_measures: str,
    monkeypatch: pytest.MonkeyPatch,
    read: str,
) -> None:
    # Arrange
    _fail_backfill(run_without_measures, monkeypatch)

    # Act
    body = _read(versioned_client, run_without_measures, read)

    # Assert
    assert body["measures_computing"] == []
    unavailable = body["measures_unavailable"]
    assert [held["name"] for held in unavailable] == sorted(_MEASURES)
    assert {held["reason"] for held in unavailable} == {"backfill-failed"}
    assert all(_OUT_OF_MEMORY in held["detail"] for held in unavailable), unavailable


@pytest.mark.parametrize("read", ["measures", "derived values"])
def test_a_measure_a_backfill_adds_during_a_read_is_still_named_as_being_computed(
    versioned_client: TestClient,
    run_without_measures: str,
    monkeypatch: pytest.MonkeyPatch,
    read: str,
) -> None:
    # Arrange
    _publish_after_the_next_read(run_without_measures, monkeypatch)

    # Act
    body = _read(versioned_client, run_without_measures, read)

    # Assert
    assert body["measures_computing"] == _MEASURES


def test_a_measure_whose_failure_is_recorded_during_a_read_is_in_one_list_only(
    versioned_client: TestClient, run_without_measures: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _fail_backfill(run_without_measures, monkeypatch)
    networks_type = type(get_runner().networks)
    list_measure_failures = networks_type.list_measure_failures
    reads: list[bool] = []

    def list_after_first_read(self: Any, *args: Any, **kwargs: Any) -> Any:
        failures = list_measure_failures(self, *args, **kwargs)
        if not reads:
            reads.append(True)
            return []
        return failures

    monkeypatch.setattr(networks_type, "list_measure_failures", list_after_first_read)

    # Act
    body = _read(versioned_client, run_without_measures, "measures")

    # Assert
    unavailable = {held["name"] for held in body["measures_unavailable"]}
    assert not unavailable & set(body["measures_computing"]), body
    assert unavailable | set(body["measures_computing"]) == set(_MEASURES), body
