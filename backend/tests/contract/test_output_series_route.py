"""The gapped network is the dispatch network solved by a stub solver that reports
generator "gas" a p of 30.0 then NaN over "now" and "later", which `GET …/results` leaves
out whole and the output reads keep. The solved solver harness cannot report a NaN."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.network_warehouse import (
    PostgresqlNetworkWarehouse,
)
from tz_ps_models import ObjectKey
from tz_ps_runner import Runner

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH
from tests.support.api_client import (
    DISPATCH_PER_SNAPSHOT,
    add_components,
    build_client,
    build_client_on,
    build_component_bodies,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
    set_runner,
    store_dispatch_network,
    use_storage,
)
from tests.support.stub_runner import build_series_result, build_stub_runner
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_object_store, get_persistence
from tz_ps_conductor.series_patch import STAGING_KEY_PREFIX

_NEVER_HELD = "0123456789abcdef"
_IMMUTABLE = "private, max-age=31536000, immutable"
_GAPPED = (DISPATCH_PER_SNAPSHOT[0], float("nan"))
_JSON_READS = {
    "series": "results/series",
    "index": "results/series:index",
    "item": "results/series/generators/p/gas",
}


def _build_solved_client(stack: ExitStack, runner: Runner) -> TestClient:
    set_runner(stack.enter_context(pytest.MonkeyPatch.context()), runner)
    client = build_client(stack)
    store_dispatch_network(client)
    run_id: str = post(client, f"{network_url()}/runs").json()["id"]
    assert poll_until_terminal(client, run_id).json()["status"] == "succeeded"
    return client


@pytest.fixture
def gapped_client(run_store: DurableRunStore) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield _build_solved_client(
            stack, build_stub_runner(run_store, build_series_result("gas", _GAPPED))
        )


@pytest.fixture
def unversioned_gapped_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    use_storage(monkeypatch, storage_by_backend["unversioned"])
    runner = build_stub_runner(get_persistence().run_store, build_series_result("gas", _GAPPED))
    with ExitStack() as stack:
        yield _build_solved_client(stack, runner)


@pytest.fixture
def unversioned_client(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])


def _set_every_full_load_to_raise(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this read must load no whole network")

    monkeypatch.setattr(Project, "get_network", refuse)
    for warehouse in (GitJsonNetworkWarehouse, JsonNetworkWarehouse, PostgresqlNetworkWarehouse):
        monkeypatch.setattr(warehouse, "get_version", refuse)


def _read(response: Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def _read_version(client: TestClient) -> str:
    version_id: str = _read(get(client, network_url()))["version_id"]
    return version_id


def _read_csv(client: TestClient, version: str) -> Response:
    body = {"type": "generators", "attribute": "p", "components": ["gas"], "version": version}
    return post(client, f"{network_url()}/results/series:csv", body)


def _build_series_by_identity(series: dict[str, Any]) -> dict[str, Any]:
    return {
        f"{token}.{attribute}.{component}": held
        for token, attributes in series.items()
        for attribute, components in attributes.items()
        for component, held in components.items()
    }


def test_an_output_series_holding_a_value_that_is_not_a_finite_number_is_read_whole(
    gapped_client: TestClient,
) -> None:
    # Act
    read = _read(get(gapped_client, f"{network_url()}/results/series?type=generators&attribute=p"))
    item = _read(get(gapped_client, f"{network_url()}/{_JSON_READS['item']}"))

    # Assert
    assert read["timesteps"] == ["now", "later"]
    assert read["series"]["generators"]["p"]["gas"] == [30.0, "NaN"]
    assert item["values"] == [30.0, "NaN"]


def test_an_output_csv_holding_a_value_that_is_not_a_finite_number_writes_it_as_nan(
    gapped_client: TestClient,
) -> None:
    # Act
    response = _read_csv(gapped_client, _read_version(gapped_client))

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].split(";")[0] == "text/csv"
    assert response.headers["content-disposition"] == 'attachment; filename="generators-p.csv"'
    assert response.text.split("\r\n") == ["timestep,gas [MW]", "now,30", "later,NaN"]


@pytest.mark.parametrize(
    ("path", "problem"),
    [
        ("generators/q/gas", "series-not-found"),
        ("loads/p/demand", "series-not-found"),
        ("generators/p/ghost", "component-not-found"),
        ("widgets/p/gas", "component-type-not-found"),
    ],
)
def test_an_output_series_item_no_solve_wrote_is_404_without_a_full_load(
    gapped_client: TestClient, monkeypatch: pytest.MonkeyPatch, path: str, problem: str
) -> None:
    # Arrange
    _set_every_full_load_to_raise(monkeypatch)

    # Act
    response = get(gapped_client, f"{network_url()}/results/series/{path}")

    # Assert
    assert response.status_code == 404, response.text
    assert response.json()["type"] == f"/problems/{problem}"


def test_a_held_output_series_item_is_read_without_a_full_load_of_the_network(
    gapped_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _set_every_full_load_to_raise(monkeypatch)

    # Act
    item = _read(get(gapped_client, f"{network_url()}/{_JSON_READS['item']}"))

    # Assert
    assert item["values"] == [30.0, "NaN"]


def test_an_output_read_leaves_no_staged_object_behind(gapped_client: TestClient) -> None:
    # Act
    _read(get(gapped_client, f"{network_url()}/results/series?type=generators"))

    # Assert
    held = list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))
    assert held == [], held


@pytest.mark.parametrize("read", list(_JSON_READS))
def test_an_output_read_naming_a_version_is_cacheable_for_good_on_an_unversioned_warehouse(
    unversioned_gapped_client: TestClient, read: str
) -> None:
    # Arrange
    version = _read_version(unversioned_gapped_client)

    # Act
    named = get(unversioned_gapped_client, f"{network_url()}/{_JSON_READS[read]}?version={version}")
    current = get(unversioned_gapped_client, f"{network_url()}/{_JSON_READS[read]}")

    # Assert
    assert named.status_code == 200, named.text
    assert named.headers["Cache-Control"] == _IMMUTABLE
    assert current.status_code == 200, current.text
    assert "Cache-Control" not in current.headers


@pytest.mark.parametrize("read", ["series", "csv"])
def test_an_output_read_at_a_version_never_held_is_404_on_an_unversioned_warehouse(
    unversioned_client: TestClient, read: str
) -> None:
    # Arrange
    assert create_project(unversioned_client).status_code == 201
    assert create_network(unversioned_client, timesteps=["t0", "t1"]).status_code == 201

    # Act
    if read == "csv":
        response = _read_csv(unversioned_client, _NEVER_HELD)
    else:
        response = get(unversioned_client, f"{network_url()}/results/series?version={_NEVER_HELD}")

    # Assert
    assert response.status_code == 404, response.text
    assert response.json()["type"] == "/problems/version-not-found"


def test_paged_output_reads_give_the_series_the_results_give_on_an_unversioned_warehouse(
    unversioned_client: TestClient,
) -> None:
    # Arrange
    assert create_project(unversioned_client).status_code == 201
    assert create_network(unversioned_client, timesteps=["t0", "t1"]).status_code == 201
    add_components(unversioned_client, build_component_bodies(SINGLE_SNAPSHOT_DISPATCH))
    written = put(
        unversioned_client, f"{network_url()}/series/loads/p_set/demand", {"values": [30.0, 20.0]}
    )
    assert written.status_code == 200, written.text
    run_id: str = post(unversioned_client, f"{network_url()}/runs").json()["id"]
    assert poll_until_terminal(unversioned_client, run_id).json()["status"] == "succeeded"
    results = _read(get(unversioned_client, f"{network_url()}/results"))
    current = _read_version(unversioned_client)

    # Act
    pages = [
        get(unversioned_client, f"{network_url()}/results/series?offset={offset}&limit=1")
        for offset in range(2)
    ]
    index = _read(get(unversioned_client, f"{network_url()}/results/series:index"))

    # Assert
    joined: dict[str, list[Any]] = {}
    for page in pages:
        assert (_read(page)["version_id"], page.headers["ETag"]) == (current, f'"{current}"')
        for identity, values in _build_series_by_identity(page.json()["series"]).items():
            joined.setdefault(identity, []).extend(values)
    expected = {
        identity: values
        for identity, values in _build_series_by_identity(results["outputs"]).items()
        if isinstance(values, list)
    }
    assert expected, "the results hold no series, so this test proves nothing"
    assert joined == expected
    assert _build_series_by_identity(index["series"]) == dict.fromkeys(expected, 2)
