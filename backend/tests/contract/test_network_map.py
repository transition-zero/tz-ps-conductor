from __future__ import annotations

import statistics
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401
from fastapi.testclient import TestClient
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, Parameter, ValueKind
from tz_ps_testing.paths import BACKEND

from tests.steps.api_client import (
    build_client_on,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
)
from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_warehouse

_SCIGRID = BACKEND / "tests" / "fixtures" / "pypsa_examples" / "scigrid_de.nc"
_COLUMNS = {
    "buses": ("name", "x", "y", "carrier", "v_nom"),
    "lines": ("name", "bus0", "bus1", "s_nom", "length"),
    "transformers": ("name", "bus0", "bus1", "s_nom"),
    "links": ("name", "bus0", "bus1", "carrier", "p_nom", "ports"),
    "generators": ("name", "bus", "carrier", "p_nom"),
    "loads": ("name", "bus", "p_set"),
    "storage_units": ("name", "bus", "carrier", "p_nom"),
    "stores": ("name", "bus", "carrier", "e_nom"),
    "carriers": ("name", "color", "nice_name"),
}


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


def _map_url(version: str | None = None) -> str:
    return f"{network_url()}/map" + ("" if version is None else f"?version={version}")


def _save(network: Network) -> None:
    network.name = "baseline"
    Project.create("acme").save_network(network, title="v1")


def test_the_map_of_scigrid_holds_what_list_components_answers_column_for_column(
    client: TestClient,
) -> None:
    # Arrange
    _save(Network.load_network_file("pypsa", _SCIGRID))

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    assert body.keys() == {"version_id", *_COLUMNS}
    for url_token, columns in _COLUMNS.items():
        items = get(client, components_url(url_token)).json()["items"]
        section = body[url_token]
        assert tuple(section) == columns, url_token
        for column in columns:
            if (url_token, column) in {("loads", "p_set"), ("links", "ports")}:
                continue
            assert section[column] == [item.get(column) for item in items], (url_token, column)
    assert len(body["buses"]["name"]) == 585
    loads = get(client, components_url("loads")).json()["items"]
    series = get(client, f"{network_url()}/series?type=loads&attribute=p_set").json()["series"]
    means = {
        name: pytest.approx(statistics.fmean(values))
        for name, values in series["loads"]["p_set"].items()
    }
    assert dict(zip(body["loads"]["name"], body["loads"]["p_set"], strict=True)) == {
        load["name"]: means.get(load["name"], load.get("p_set")) for load in loads
    }


def test_a_load_answers_the_mean_of_its_series_or_its_static_value(client: TestClient) -> None:
    # Arrange
    network = Network(name="baseline", framework="pypsa")
    network.timesteps = [f"t{index}" for index in range(600)]
    network.add_component("Bus", "north")
    network.add_component("Load", "varying", bus="north", p_set=[1.0, 2.0, 3.0, 6.0] * 150)
    network.add_component("Load", "steady", bus="north", p_set=40.0)
    network.add_component("Load", "unset", bus="north")
    _save(network)

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    loads = response.json()["loads"]
    assert loads["name"] == ["steady", "unset", "varying"]
    assert loads["p_set"] == [40.0, None, 3.0]


def test_each_extra_port_a_link_uses_is_a_port_column_with_null_where_a_link_lacks_it(
    client: TestClient,
) -> None:
    # Arrange
    network = Network(name="baseline", framework="pypsa")
    for bus in ("elec", "h2", "heat"):
        network.add_component("Bus", bus)
    network.add_component("Link", "electrolyser", bus0="elec", bus1="h2", bus2="heat")
    network.add_component("Link", "interconnector", bus0="elec", bus1="h2")
    _save(network)

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    links = response.json()["links"]
    assert set(links) == {"name", "bus0", "bus1", "carrier", "p_nom", "ports"}
    assert links["name"] == ["electrolyser", "interconnector"]
    assert links["ports"] == {"bus2": ["heat", None]}


def test_a_type_the_network_holds_none_of_answers_empty_columns(client: TestClient) -> None:
    # Arrange
    create_project(client)
    create_network(client)

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["stores"] == {"name": [], "bus": [], "carrier": [], "e_nom": []}


def test_the_etag_is_the_version_id_and_a_matching_if_none_match_answers_304(
    client: TestClient,
) -> None:
    # Arrange
    create_project(client)
    create_network(client)
    first = get(client, _map_url())

    # Act
    second = client.get(_map_url(), headers={"If-None-Match": first.headers["ETag"]})

    # Assert
    assert first.status_code == 200, first.text
    assert first.headers["ETag"] == f'"{first.json()["version_id"]}"'
    assert second.status_code == 304
    assert second.headers["ETag"] == first.headers["ETag"]


@pytest.mark.parametrize(
    ("url", "slug"),
    [
        (f"{network_url(network='missing')}/map", "network-not-found"),
        (_map_url(version="missing"), "version-not-found"),
    ],
    ids=["network", "version"],
)
def test_a_missing_network_or_version_answers_404(client: TestClient, url: str, slug: str) -> None:
    # Arrange
    create_project(client)
    create_network(client)

    # Act
    response = get(client, url)

    # Assert
    assert response.status_code == 404
    assert response.json()["type"] == f"/problems/{slug}"


@pytest.mark.calliope
def test_a_calliope_network_answers_422_map_not_supported(client: TestClient) -> None:
    # Arrange
    create_project(client)
    create_network(client, framework="calliope")

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 422, response.text
    problem: dict[str, Any] = response.json()
    assert problem["type"] == "/problems/map-not-supported"


def test_a_load_holding_p_set_as_a_constant_parameter_answers_it(client: TestClient) -> None:
    # Arrange
    network = Network(name="baseline", framework="pypsa")
    network.add_component("Bus", "north")
    network.add_component("Load", "steady", bus="north")
    load = network.find_component("Load", "steady")
    assert load is not None
    load.set_parameter(Parameter(attribute="p_set", value_kind=ValueKind.CONSTANT, values=(40.0,)))
    _save(network)

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["loads"]["p_set"] == [40.0]


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_load_with_a_short_series_held_inline_answers_its_mean(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = [f"t{index}" for index in range(24)]
        network.add_component("Bus", "north")
        network.add_component("Load", "varying", bus="north", p_set=[1.0, 2.0, 3.0, 6.0] * 6)
        _save(network)

        # Act
        response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["loads"]["p_set"] == [3.0]


@pytest.mark.calliope
def test_a_conditional_read_of_a_calliope_network_answers_422_not_304(
    client: TestClient,
) -> None:
    # Arrange
    create_project(client)
    create_network(client, framework="calliope")

    # Act
    response = client.get(_map_url(), headers={"If-None-Match": "*"})

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/map-not-supported"


def test_a_network_of_a_framework_this_deployment_lacks_answers_unknown_framework(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    create_project(client)
    create_network(client)
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/unknown-framework"


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_component_with_a_blank_type_leaves_the_rest_of_the_map(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        create_project(client)
        create_network(client)
        network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
        bus: dict[str, Any] = {"name": "north", "component_type": "Bus", "x": 9.5, "y": 53.1}
        network.add_or_replace(ComponentModel(**bus))
        network.add_or_replace(ComponentModel(name="untyped", component_type=""))
        get_warehouse().networks.update(NetworkKey(project="acme", name="baseline"), network, "add")

        # Act
        response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["buses"]["name"] == ["north"]


@pytest.mark.parametrize("stored_type", ["\tLoad ", "Load\xa0"])
def test_a_load_whose_stored_type_has_surrounding_whitespace_answers_its_mean(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], stored_type: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, default_storage)
        create_project(client)
        create_network(client, timesteps=("t0", "t1"))
        network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
        network.timesteps = ("t0", "t1")
        load = ComponentModel(name="demand", component_type=stored_type)
        network.add_or_replace(load)
        load.set_parameter(Parameter(attribute="p_set", values=(2.0, 4.0)), check_capability=False)
        get_warehouse().networks.update(NetworkKey(project="acme", name="baseline"), network, "add")

        # Act
        response = get(client, _map_url())
        series = get(client, f"{network_url()}/series?type=loads&attribute=p_set")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["loads"]["p_set"] == [3.0]
    assert series.json()["series"]["loads"]["p_set"] == {"demand": [2.0, 4.0]}


def test_an_earlier_version_answers_its_own_map(client: TestClient) -> None:
    # Arrange
    network = Network(name="baseline", framework="pypsa")
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "north")
    network.add_component("Load", "demand", bus="north", p_set=[1.0, 3.0])
    project = Project.create("acme")
    first = project.save_network(network, title="v1").version_id
    network.add_or_replace_component("Load", "demand", bus="north", p_set=[5.0, 7.0])
    project.save_network_version(network, title="v2")

    # Act
    response = get(client, _map_url(version=first))

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["version_id"] == first
    assert response.headers["ETag"] == f'"{first}"'
    assert response.json()["loads"]["p_set"] == [2.0]


def _store_components(client: TestClient, *components: dict[str, Any]) -> None:
    create_project(client)
    create_network(client)
    network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
    for component in components:
        network.add_or_replace(ComponentModel(**component))
    get_warehouse().networks.update(NetworkKey(project="acme", name="baseline"), network, "add")


def test_a_coordinate_that_is_not_a_number_answers_null_and_keeps_the_rest(
    client: TestClient,
) -> None:
    # Arrange
    _store_components(
        client,
        {"name": "north", "component_type": "Bus", "x": 9.5, "y": 53.1},
        {"name": "south", "component_type": "Bus", "x": "bad", "y": 48.1},
        {"name": "east", "component_type": "Bus", "x": True, "y": 50.0},
        {"name": "west", "component_type": "Bus", "x": "12", "y": 51.0},
    )

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["buses"]["x"] == [None, 9.5, None, None]


def test_a_text_that_is_not_a_string_answers_null_and_keeps_the_rest(client: TestClient) -> None:
    # Arrange
    _store_components(
        client,
        {"name": "north", "component_type": "Bus", "carrier": "AC"},
        {"name": "south", "component_type": "Bus", "carrier": 7},
        {"name": "dual", "component_type": "Link", "bus0": "north", "bus1": "south", "bus2": 3},
    )

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["buses"]["carrier"] == ["AC", None]
    assert response.json()["links"]["ports"] == {"bus2": [None]}


def test_a_port_number_with_a_leading_zero_is_not_a_link_port(client: TestClient) -> None:
    # Arrange
    link = {"name": "dual", "component_type": "Link", "bus0": "elec", "bus1": "elec"}
    _store_components(
        client,
        {"name": "elec", "component_type": "Bus"},
        {**link, "bus2": "elec", "bus02": "elec"},
    )

    # Act
    response = get(client, _map_url())

    # Assert
    assert response.status_code == 200, response.text
    assert set(response.json()["links"]["ports"]) == {"bus2"}


def test_two_stored_spellings_of_one_load_answer_the_declared_spelling_once(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, default_storage)
        create_project(client)
        create_network(client, timesteps=("t0", "t1"))
        network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
        network.timesteps = ("t0", "t1")
        for stored_type, values in (("Load ", (10.0, 20.0)), ("Load", (2.0, 4.0))):
            load = ComponentModel(name="demand", component_type=stored_type)
            network.add_or_replace(load)
            load.set_parameter(Parameter(attribute="p_set", values=values), check_capability=False)
        get_warehouse().networks.update(NetworkKey(project="acme", name="baseline"), network, "add")

        # Act
        response = get(client, _map_url())
        series = get(client, f"{network_url()}/series?type=loads&attribute=p_set")

    # Assert
    assert response.status_code == 200, response.text
    assert response.json()["loads"]["name"] == ["demand"]
    assert response.json()["loads"]["p_set"] == [3.0]
    assert series.json()["series"]["loads"]["p_set"] == {"demand": [2.0, 4.0]}
