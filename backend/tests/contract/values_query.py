from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import SolveResult
from tz_ps_datawarehouse.adapters.outbound import _grouped_values
from tz_ps_models import (
    DerivedValue,
    NetworkKey,
    NetworkStatus,
    ObjectKey,
    QueriedValue,
    QueriedValueKind,
    RunAttempt,
    ValueQuery,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_client import (
    add_components,
    build_client_on,
    create_network,
    create_project,
    network_url,
    patch_bytes,
    post,
)
from tests.support.solved_versions import write_solved_version
from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_warehouse


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


@pytest.fixture
def version_id(client: TestClient) -> str:
    network = Network("baseline", "pypsa")
    network.set_timesteps(["t0", "t1", "t2", "t3"])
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
        p_max_pu=[0.2, 0.4, 0.6, 0.8],
    )
    network.add_component("Generator", "wind", bus="north", carrier="wind")
    return str(Project.create("acme").save_network(network, title="v1").version_id)


@pytest.fixture
def answered(request: pytest.FixtureRequest, default_storage: dict[str, object]) -> None:
    callspec = getattr(request.node, "callspec", None)
    is_unversioned = callspec is not None and callspec.params.get("backend") == "unversioned"
    if default_storage.get("warehouse_kind") == "POSTGRESQL" and not is_unversioned:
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


@pytest.mark.usefixtures("answered")
def test_a_value_that_varies_over_time_is_reduced_over_each_snapshot(
    client: TestClient, version_id: str
) -> None:
    response = _query(
        client, value={"kind": "attribute", "name": "p_max_pu"}, group_by=["time", "carrier"]
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["time"] == {"offset": 0, "limit": 4, "reduced_by": "mean", "starts": [0, 1, 2, 3]}
    assert body["keys"] == [
        {"by": "carrier", "values": ["wind", "gas"], "total": 2, "has_other": False}
    ]
    assert [series["values"] for series in body["series"]] == [
        [1.0, 1.0, 1.0, 1.0],
        [0.2, 0.4, 0.6, 0.8],
    ]


def test_a_value_a_solve_writes_needs_the_version_s_results(
    client: TestClient, version_id: str
) -> None:
    response = _query(client, value={"kind": "attribute", "name": "p"})

    assert response.status_code == 409, response.text
    assert response.json()["type"] == "/problems/network-not-solved"


@pytest.mark.usefixtures("answered")
def test_results_are_read_from_the_version_asked_for(client: TestClient, version_id: str) -> None:
    # Arrange
    key = NetworkKey(project="acme", name="baseline")
    solved = write_solved_version(key, ["gas", "wind"], ["t0", "t1", "t2", "t3"], 3.0)
    project = Project.get("acme")
    edited = project.get_network("baseline")
    edited.add_component("Bus", "south")
    project.save_network(edited, title="an edit after the solve")

    # Act
    current = _query(client, value={"kind": "attribute", "name": "p"})
    asked_for = post(
        client,
        f"{network_url()}/values:query?version={solved.version_id}",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p"},
            "group_by": ["carrier"],
        },
    )

    # Assert
    assert current.status_code == 409, current.text
    assert asked_for.status_code == 200, asked_for.text
    body = asked_for.json()
    assert (body["version_id"], body["results_run_id"]) == (solved.version_id, "run-baseline")
    assert body["series"][0]["values"] == [3.0, 3.0]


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


def test_a_measure_is_not_kept_on_postgresql_and_needs_results_elsewhere(
    client: TestClient, version_id: str, default_storage: dict[str, object]
) -> None:
    expected = (
        (501, "measures-not-kept")
        if default_storage.get("warehouse_kind") == "POSTGRESQL"
        else (409, "network-not-solved")
    )

    response = _query(client, value={"kind": "measure", "name": "supply"})

    assert (response.status_code, response.json()["type"]) == (
        expected[0],
        f"/problems/{expected[1]}",
    ), response.text


@pytest.mark.usefixtures("answered")
def test_a_weighted_mean_over_time_matches_the_expression_engine(client: TestClient) -> None:
    # Arrange
    timesteps = ["t0", "t1", "t2", "t3"]
    network = Network("weighted", "pypsa")
    network.set_timesteps(timesteps)
    network.snapshot_weightings = {"generators": [1.0, 1.0, 2.0, 4.0]}
    network.add_component("Bus", "north")
    network.add_component("Generator", "a", bus="north", p_max_pu=[0.1, 0.2, 0.3, 0.4])
    network.add_component("Generator", "b", bus="north", p_max_pu=[1.0, 0.0, 1.0, 0.0])
    project = Project.create("acme")
    project.save_network(network, title="v1")
    solved = write_solved_version(
        NetworkKey(project="acme", name="weighted"), ["a", "b"], timesteps, 0.0
    )
    derived = project.calculate_derived_values(
        "weighted",
        version_id=solved.version_id,
        derived_values=[
            DerivedValue(name="mean", expression="mean(Generator.p_max_pu, over=time)")
        ],
    )
    cells = derived.results[0].cells
    assert cells is not None and cells.components is not None
    expected = dict(zip(cells.components, cells.values[:, 0].tolist(), strict=True))

    # Act
    response = post(
        client,
        f"{network_url(network='weighted')}/values:query?version={solved.version_id}",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_max_pu"},
            "group_by": ["component"],
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    answered = dict(zip(body["keys"][0]["values"], body["series"][0]["values"], strict=True))
    assert answered == pytest.approx(expected)
    assert expected != pytest.approx({"a": 0.25, "b": 0.5})


@pytest.mark.usefixtures("answered")
def test_an_answer_over_the_size_limit_is_refused_as_query_too_large(
    client: TestClient, version_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 3)

    response = _query(
        client, value={"kind": "attribute", "name": "p_max_pu"}, group_by=["time", "carrier"]
    )

    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/query-too-large"


@pytest.mark.usefixtures("answered")
def test_a_window_past_the_last_snapshot_answers_an_empty_window(
    client: TestClient, version_id: str
) -> None:
    response = _query(
        client,
        value={"kind": "attribute", "name": "p_max_pu"},
        group_by=["time", "carrier"],
        time={"offset": 10},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["time"] == {"offset": 10, "limit": 0, "reduced_by": "mean", "starts": []}
    assert body["series"] == []


@pytest.mark.usefixtures("answered")
def test_a_later_failed_run_changes_nothing_the_solved_version_answers(
    client: TestClient, version_id: str
) -> None:
    # Arrange
    key = NetworkKey(project="acme", name="baseline")
    solved = write_solved_version(key, ["gas", "wind"], ["t0", "t1", "t2", "t3"], 3.0)
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/job-failed/0/output/topology.json"),
        series=ObjectKey("handover/job-failed/0/output/series.parquet"),
    )
    write_solved_handover(handover, status=NetworkStatus.FAILED)
    failed = get_warehouse().networks.update(
        key,
        SolveResult(RunAttempt(run_id="run-failed", attempt_id="job-failed"), handover),
        "a failed run",
        parent_version_id=solved.version_id,
    )
    body = {
        "component_type": "generators",
        "value": {"kind": "attribute", "name": "p"},
        "group_by": ["carrier"],
    }

    # Act
    asked_for = post(client, f"{network_url()}/values:query?version={solved.version_id}", body)
    current = post(client, f"{network_url()}/values:query", body)

    # Assert
    assert asked_for.status_code == 200, asked_for.text
    answered = asked_for.json()
    assert (answered["results_run_id"], answered["series"][0]["values"]) == (
        "run-baseline",
        [3.0, 3.0],
    )
    assert failed.version_id != solved.version_id
    assert current.status_code == 409, current.text


@pytest.mark.usefixtures("answered")
def test_components_combine_in_each_snapshot_before_time_reduces(client: TestClient) -> None:
    """Decision 33: the larger of two winds in each snapshot is 1 throughout, so their
    mean over time is 1; reduced over time first, each would be 0.5."""
    # Arrange
    network = Network("order", "pypsa")
    network.set_timesteps(["t0", "t1", "t2", "t3"])
    network.add_component("Bus", "north")
    network.add_component(
        "Generator", "w1", bus="north", carrier="wind", p_max_pu=[1.0, 0.0, 1.0, 0.0]
    )
    network.add_component(
        "Generator", "w2", bus="north", carrier="wind", p_max_pu=[0.0, 1.0, 0.0, 1.0]
    )
    Project.create("acme").save_network(network, title="v1")

    # Act
    response = post(
        client,
        f"{network_url(network='order')}/values:query",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_max_pu"},
            "group_by": ["carrier"],
            "aggregate": "max",
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == [1.0]


@pytest.mark.usefixtures("answered")
def test_a_value_stated_as_unset_adds_nothing_to_its_group(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    """A series of more than two values is held apart, in parquet, which keeps NaN as a
    number where a value in the document reaches DuckDB as null."""
    with ExitStack() as stack:
        # Arrange
        client = build_client_on(
            stack, monkeypatch, {**default_storage, "max_inline_series_length": 2}
        )
        unset = float("nan")
        network = Network("baseline", "pypsa")
        network.set_timesteps(["t0", "t1", "t2", "t3"])
        network.add_component("Bus", "north")
        network.add_component(
            "Generator", "gas", bus="north", carrier="gas", p_nom=10.0, p_max_pu=[0.2] * 4
        )
        network.add_component(
            "Generator",
            "unset",
            bus="north",
            carrier="gas",
            p_nom=unset,
            p_max_pu=[unset, 0.5, unset, 0.5],
        )
        network.add_component(
            "Generator", "spare", bus="north", carrier="spare", p_nom=unset, p_max_pu=[unset] * 4
        )
        Project.create("acme").save_network(network, title="v1")

        # Act
        split = _query(client, split_by_sign=True)
        over_time = _query(
            client,
            value={"kind": "attribute", "name": "p_max_pu"},
            group_by=["time", "carrier"],
            split_by_sign=True,
        )

    # Assert
    assert split.status_code == 200, split.text
    assert split.json()["keys"][0]["values"] == ["gas", "spare"]
    assert split.json()["series"][0]["values"] == [10.0, None]
    assert split.json()["series"][0]["negative"] == [0.0, None]
    assert over_time.status_code == 200, over_time.text
    assert over_time.json()["keys"][0]["values"] == ["gas", "spare"]
    gas, spare = over_time.json()["series"]
    assert gas["values"] == pytest.approx([0.2, 0.7, 0.2, 0.7])
    assert spare["values"] == [None, None, None, None]


@pytest.mark.usefixtures("answered")
def test_an_m4_of_more_columns_than_snapshots_keeps_every_snapshot(
    client: TestClient, version_id: str
) -> None:
    response = _query(
        client,
        value={"kind": "attribute", "name": "p_max_pu"},
        group_by=["time", "carrier"],
        filters={"carrier": ["gas"]},
        time={"reduce": "m4", "max_points": 2**32},
    )

    assert response.status_code == 200, response.text
    series = response.json()["series"][0]
    assert (series["values"], series["at"]) == ([0.2, 0.4, 0.6, 0.8], [0, 1, 2, 3])


@pytest.mark.usefixtures("answered")
def test_an_m4_of_one_column_per_snapshot_over_a_long_window_keeps_every_snapshot(
    client: TestClient,
) -> None:
    """50,000 snapshots: a snapshot's index times the column count passes INT32's
    largest value."""
    # Arrange
    count = 50_000
    network = Network("long", "pypsa")
    network.set_timesteps([f"t{index}" for index in range(count)])
    network.add_component("Bus", "north")
    network.add_component("Generator", "a", bus="north")
    Project.create("acme").save_network(network, title="v1")

    # Act
    response = post(
        client,
        f"{network_url(network='long')}/values:query",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_max_pu"},
            "group_by": ["time"],
            "time": {"reduce": "m4", "max_points": count},
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["at"] == list(range(count))


@pytest.mark.usefixtures("answered")
def test_a_bucket_whose_snapshots_weigh_nothing_is_a_gap(client: TestClient) -> None:
    # Arrange
    network = Network("weightless", "pypsa")
    network.set_timesteps(["t0", "t1", "t2", "t3"])
    network.snapshot_weightings = {"generators": [0.0, 0.0, 1.0, 1.0]}
    network.add_component("Bus", "north")
    network.add_component("Generator", "a", bus="north", p_max_pu=[0.1, 0.2, 0.3, 0.4])
    Project.create("acme").save_network(network, title="v1")

    # Act
    response = post(
        client,
        f"{network_url(network='weightless')}/values:query",
        {
            "component_type": "generators",
            "value": {"kind": "attribute", "name": "p_max_pu"},
            "group_by": ["time"],
            "time": {"bucket_starts": [0, 2]},
        },
    )

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == [None, pytest.approx(0.35)]


@pytest.mark.usefixtures("answered")
def test_a_change_of_the_derived_values_keeps_the_run_whose_results_are_read(
    client: TestClient, version_id: str
) -> None:
    # Arrange
    write_solved_version(
        NetworkKey(project="acme", name="baseline"), ["gas", "wind"], ["t0", "t1", "t2", "t3"], 3.0
    )
    kept = Project.get("acme").update_derived_values(
        "baseline",
        [DerivedValue(name="mean", expression="mean(Generator.p, over=time)")],
        title="a derived value",
    )

    # Act
    response = _query(client, value={"kind": "attribute", "name": "p"})

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["version_id"], body["results_run_id"]) == (kept.version_id, "run-baseline")


def _build_constant(name: str, attribute: str, value: float) -> dict[str, object]:
    return {
        "component_type": "Generator",
        "component_name": name,
        "attribute": attribute,
        "value_kind": "constant",
        "values": [value],
    }


@pytest.mark.usefixtures("answered")
def test_a_constant_a_solve_writes_is_read_as_the_component_s_value(
    client: TestClient, version_id: str
) -> None:
    write_solved_version(
        NetworkKey(project="acme", name="baseline"),
        ["wind"],
        ["t0", "t1", "t2", "t3"],
        0.0,
        statics=[
            _build_constant("gas", "p_nom_opt", 150.0),
            _build_constant("wind", "p_nom_opt", 50.0),
        ],
    )

    response = _query(client, value={"kind": "attribute", "name": "p_nom_opt"})

    assert response.status_code == 200, response.text
    assert response.json()["series"][0]["values"] == [150.0, 50.0]


@pytest.mark.usefixtures("answered")
def test_a_constant_of_a_value_over_time_holds_at_every_snapshot(
    client: TestClient, version_id: str
) -> None:
    write_solved_version(
        NetworkKey(project="acme", name="baseline"),
        ["wind"],
        ["t0", "t1", "t2", "t3"],
        3.0,
        statics=[_build_constant("gas", "p", 7.0)],
    )

    response = _query(
        client, value={"kind": "attribute", "name": "p"}, group_by=["time", "carrier"]
    )

    assert response.status_code == 200, response.text
    assert [series["values"] for series in response.json()["series"]] == [
        [7.0, 7.0, 7.0, 7.0],
        [3.0, 3.0, 3.0, 3.0],
    ]


@pytest.mark.usefixtures("answered")
def test_a_filter_that_keeps_no_component_answers_no_series_however_long_the_window(
    client: TestClient, version_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 3)

    response = _query(
        client,
        value={"kind": "attribute", "name": "p_max_pu"},
        group_by=["time"],
        filters={"carrier": ["nuclear"]},
    )

    assert response.status_code == 200, response.text
    assert response.json()["series"] == []


@pytest.mark.usefixtures("answered")
@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_constant_an_inline_series_and_a_parquet_series_are_read_together(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(
            stack, monkeypatch, {**storage_by_backend[backend], "max_inline_series_length": 2}
        )
        create_project(client)
        create_network(client, timesteps=("t0", "t1", "t2", "t3"))
        add_components(
            client,
            (
                {"name": "north", "component_type": "Bus"},
                {"name": "g1", "component_type": "Generator", "bus": "north", "carrier": "a"},
                {
                    "name": "g2",
                    "component_type": "Generator",
                    "bus": "north",
                    "carrier": "b",
                    "p_max_pu": 0.5,
                },
                {"name": "g3", "component_type": "Generator", "bus": "north", "carrier": "c"},
            ),
        )
        _patch_series(client, {"g1": [0.1, 0.2, 0.3, 0.4]})
        # The slice leaves g1 in parquet at two values; g3, written after it, stays inline.
        sliced = post(client, f"{network_url()}/timesteps:slice", {"keep": ["t0", "t1"]})
        assert sliced.is_success, sliced.text
        _patch_series(client, {"g3": [0.3, 0.4]})

        # Act
        response = _query(
            client, value={"kind": "attribute", "name": "p_max_pu"}, group_by=["time", "carrier"]
        )

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    by_carrier = {
        body["keys"][0]["values"][series["groups"][0]]: series["values"]
        for series in body["series"]
    }
    assert by_carrier == {
        "a": pytest.approx([0.1, 0.2]),
        "b": pytest.approx([0.5, 0.5]),
        "c": pytest.approx([0.3, 0.4]),
    }


def _patch_series(client: TestClient, by_generator: dict[str, list[float]]) -> None:
    response = patch_bytes(
        client,
        f"{network_url()}/series",
        json.dumps({"generators": {"p_max_pu": by_generator}}).encode("utf-8"),
        "application/json",
    )
    assert response.is_success, response.text


@pytest.mark.usefixtures("answered")
@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_year_of_a_2019_size_network_in_daily_buckets_answers_inside_the_size_limit(
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    # Arrange
    generators, snapshots = 2643, 8760
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        network = Network("baseline", "pypsa")
        network.set_timesteps([f"t{index}" for index in range(snapshots)])
        network.add_component("Bus", "north")
        for index in range(generators):
            network.add_component(
                "Generator", f"g{index}", bus="north", carrier=f"carrier_{index % 12}"
            )
        Project.create("acme").save_network(network, title="v1")
        write_solved_version(
            NetworkKey(project="acme", name="baseline"),
            [f"g{index}" for index in range(generators)],
            network.timesteps,
            1.0,
        )

        # Act
        response = _query(
            client,
            value={"kind": "attribute", "name": "p"},
            group_by=["time", "carrier"],
            time={"bucket_starts": list(range(0, snapshots, 24))},
        )

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["keys"][0]["total"] == 12
    assert [len(series["values"]) for series in body["series"]] == [365] * 12
    assert {value for series in body["series"] for value in series["values"]} == {220.0, 221.0}
