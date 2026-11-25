from __future__ import annotations

from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401
from fastapi.testclient import TestClient
from tz_ps_models import QueriedValue, QueriedValueKind, ValueQuery

from tests.steps.api_client import build_client_on, network_url, post
from tz_ps_conductor import Network, Project


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


@pytest.fixture
def version_id(client: TestClient) -> str:
    network = Network("baseline", "pypsa")
    network.add_component("Bus", "north")
    network.add_component(
        "Generator",
        "gas",
        bus="north",
        carrier="gas",
        p_nom=10.0,
        capital_cost=30.0,
        committable=True,
        p_nom_max=float("inf"),
        p_nom_set=5.0,
    )
    network.add_component("Generator", "wind", bus="north", carrier="wind")
    return str(Project.create("acme").save_network(network, title="v1").version_id)


@pytest.fixture
def answered(request: pytest.FixtureRequest, default_storage: dict[str, object]) -> None:
    if default_storage.get("warehouse_kind") == "POSTGRESQL":
        request.applymarker(
            pytest.mark.xfail(
                reason="the PostgreSQL warehouse groups no attribute's values yet (#2495)",
                strict=True,
            )
        )


def _query(client: TestClient, **body: Any) -> Any:
    return post(
        client,
        f"{network_url()}/values:query",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_nom"},
            "group_by": ["carrier"],
            **body,
        },
    )


@pytest.mark.usefixtures("answered")
def test_a_value_read_answers_the_version_the_value_and_its_groups(
    client: TestClient, version_id: str
) -> None:
    response = _query(client)

    assert response.status_code == 200, response.text
    assert response.headers["etag"] == f'"{version_id}"'
    assert response.json() == {
        "version_id": version_id,
        "results_run_id": None,
        "value": {"kind": "attribute", "name": "p_nom", "unit": "MW", "varies_over_time": False},
        "aggregate": "sum",
        "time": None,
        "keys": [{"by": "carrier", "values": ["gas", "wind"], "total": 2, "has_other": False}],
        "series": [{"groups": [], "values": [10.0, 0.0], "negative": None, "at": None}],
    }


@pytest.mark.usefixtures("answered")
def test_a_library_query_spelling_the_type_in_another_case_reads_its_components(
    version_id: str,
) -> None:
    query = ValueQuery(
        component_type="generator",
        value=QueriedValue(QueriedValueKind.ATTRIBUTE, "p_nom"),
        group_by=("carrier",),
    )

    read = Project.get("acme").read_grouped_values("baseline", query)

    assert read.grouped.series[0].values == (10.0, 0.0)


@pytest.mark.parametrize(
    ("body", "slug"),
    [
        ({"value": {"kind": "attribute", "name": "p_nom_max_x"}}, "query-value-unknown"),
        ({"value": {"kind": "measure", "name": "no_such_measure"}}, "query-value-unknown"),
        ({"value": {"kind": "attribute", "name": "carrier"}}, "query-value-not-numeric"),
        ({"group_by": ["marginal_cost"]}, "query-key-unknown"),
        ({"group_by": ["carrier"], "filters": {"no_such_key": ["a"]}}, "query-key-unknown"),
        ({"group_by": ["time", "carrier"]}, "query-time-not-available"),
        ({"component_type": "no_such_type"}, "unknown-component-type"),
    ],
    ids=[
        "unknown-attribute",
        "unknown-measure",
        "text-value",
        "number-key",
        "unknown-filter-key",
        "time-of-a-constant",
        "unknown-type",
    ],
)
def test_a_query_the_framework_refuses_answers_its_problem(
    client: TestClient, version_id: str, body: dict[str, Any], slug: str
) -> None:
    response = _query(client, **body)

    assert response.status_code == 422, response.text
    assert response.json()["type"] == f"/problems/{slug}"


@pytest.mark.parametrize(
    "body",
    [
        {"group_by": ["carrier", "carrier"]},
        {"group_by": ["carrier", "time"]},
        {"group_by": []},
        {"group_by": ["carrier", "bus", "type", "component"]},
        {"filters": {"time": ["0"]}},
        {"limits": {"bus": {"count": 1}}},
        {"limits": {"carrier": {"count": 0}}},
        {"group_by": ["time"], "time": {"reduce": "m4"}},
        {"time": {"reduce": "m4", "max_points": 10}},
        {"group_by": ["time"], "time": {"reduce": "m4", "max_points": 10}, "split_by_sign": True},
        {"aggregate": "mean", "split_by_sign": True},
        {"time": {"offset": 2, "bucket_starts": [0, 4]}},
        {"time": {"bucket_starts": [0, 4, 4]}},
        {"time": {"limit": 4, "bucket_starts": [0, 4]}},
        {"colour_by": "carrier"},
    ],
    ids=[
        "a-key-twice",
        "time-not-first",
        "no-key",
        "four-keys",
        "a-filter-on-time",
        "a-limit-on-a-key-not-grouped",
        "a-limit-of-none",
        "m4-without-max-points",
        "m4-without-time-first",
        "m4-split-by-sign",
        "split-by-sign-of-a-mean",
        "buckets-not-from-offset",
        "buckets-not-ascending",
        "a-bucket-outside-the-window",
        "an-unknown-field",
    ],
)
def test_a_body_that_breaks_a_rule_of_its_own_is_refused_as_validation_failed(
    client: TestClient, version_id: str, body: dict[str, Any]
) -> None:
    response = _query(client, **body)

    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/validation-failed"


def test_a_value_that_varies_over_time_is_not_grouped_yet(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, value={"kind": "attribute", "name": "p_max_pu"})

    assert response.status_code == 501, response.text
    assert response.json()["type"] == "/problems/values-query-not-supported"


def test_a_version_the_network_does_not_hold_is_not_found(
    client: TestClient, version_id: str
) -> None:
    response = post(
        client,
        f"{network_url()}/values:query?version=no-such-version",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_nom"},
            "group_by": ["carrier"],
        },
    )

    assert response.status_code == 404, response.text
    assert response.json()["type"] == "/problems/version-not-found"


@pytest.mark.usefixtures("answered")
def test_a_value_that_can_hold_a_curve_charts_where_each_component_holds_a_number(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, value={"kind": "attribute", "name": "capital_cost"})

    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == [30.0, 0.0]


@pytest.mark.usefixtures("answered")
def test_a_value_a_read_component_holds_as_a_curve_is_refused_as_not_numeric(
    client: TestClient, version_id: str
) -> None:
    # Arrange
    network = Network("baseline", "pypsa")
    network.add_component("Bus", "north")
    network.add_component("Generator", "gas", bus="north", carrier="gas", capital_cost=30.0)
    network.add_component("Generator", "wind", bus="north", carrier="wind")
    network.get_component_handle("Generator", "wind").set_curve(capital_cost={0.0: 10.0, 1.0: 20.0})
    Project.get("acme").save_network_version(network, title="v2")

    # Act
    response = _query(client, value={"kind": "attribute", "name": "capital_cost"})

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/query-value-not-numeric"


@pytest.mark.usefixtures("answered")
def test_an_earlier_version_answers_its_own_values(client: TestClient, version_id: str) -> None:
    # Arrange
    network = Network("baseline", "pypsa")
    network.add_component("Bus", "north")
    network.add_component("Generator", "gas", bus="north", carrier="gas", p_nom=99.0)
    Project.get("acme").save_network_version(network, title="v2")

    # Act
    response = post(
        client,
        f"{network_url()}/values:query?version={version_id}",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_nom"},
            "group_by": ["carrier"],
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers["etag"] == f'"{version_id}"'
    assert response.json()["version_id"] == version_id
    assert response.json()["series"][0]["values"] == [10.0, 0.0]


@pytest.mark.usefixtures("answered")
def test_an_infinite_value_answers_its_extended_float_spelling_stated_or_by_default(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, value={"kind": "attribute", "name": "p_nom_max"})

    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == ["Infinity", "Infinity"]


@pytest.mark.usefixtures("answered")
def test_a_component_that_states_no_value_where_the_registry_has_no_number_holds_none(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, value={"kind": "attribute", "name": "p_nom_set"})

    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == [5.0, None]


@pytest.mark.usefixtures("answered")
def test_a_component_that_states_no_key_groups_under_the_registry_default(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, group_by=["committable"])

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["keys"][0]["values"] == ["true", "false"]
    assert body["series"][0]["values"] == [10.0, 0.0]


def test_a_measure_is_not_kept_on_postgresql_and_not_grouped_yet_elsewhere(
    client: TestClient, version_id: str, default_storage: dict[str, object]
) -> None:
    expected = (
        "measures-not-kept"
        if default_storage.get("warehouse_kind") == "POSTGRESQL"
        else "values-query-not-supported"
    )

    response = _query(client, value={"kind": "measure", "name": "supply"})

    assert response.status_code == 501, response.text
    assert response.json()["type"] == f"/problems/{expected}"
