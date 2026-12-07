"""GET /projects/{project}/networks/{name}/components:columns.

One read answers every component type a caller draws, and the aggregates over the series
among the attributes it reads. An attribute names its type, as ``buses.x`` does.
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterator
from contextlib import ExitStack
from typing import Any
from urllib.parse import urlencode

import duckdb
import pytest
import tz_ps_pypsa  # noqa: F401
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import SolveResult
from tz_ps_duckdb_filesystem import RUN_VALUES_URL, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    RunAttempt,
    ValueKind,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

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


@pytest.fixture
def client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, default_storage)


def _columns_url(**query: object) -> str:
    pairs = [
        (key, str(value))
        for key, values in query.items()
        for value in (values if isinstance(values, list) else [values])
        if value is not None
    ]
    return f"{network_url()}/components:columns?{urlencode(pairs)}"


def _save(network: Network) -> None:
    network.name = "baseline"
    Project.create("acme").save_network(network, title="v1")


def _store_unchecked(client: TestClient, *components: dict[str, Any]) -> None:
    """Writes the model straight to the warehouse, because ``Network`` refuses a value
    whose type is not the attribute's and only a stored one can reach the read."""
    create_project(client)
    create_network(client)
    network = NetworkModel(project_name="acme", name="baseline", framework_name="pypsa")
    for component in components:
        network.add_or_replace(ComponentModel(**component))
    get_warehouse().networks.update(NetworkKey(project="acme", name="baseline"), network, "add")


_SOLVED_TIMESTEPS = ("2020-01-01T00:00:00", "2020-01-01T01:00:00")


def _save_solved_generator() -> None:
    """One generator, and a solve's `p` series of 1 then 2 written to the warehouse as a
    run's publish writes it."""
    network = Network(name="baseline", framework="pypsa")
    network.timesteps = list(_SOLVED_TIMESTEPS)
    network.add_component("Bus", "north")
    network.add_component("Generator", "gas", bus="north", p_nom=10.0)
    _save(network)
    handover = _build_output_handover()
    key = NetworkKey(project="acme", name="baseline")
    networks = get_warehouse().networks
    networks.update(
        key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
        "results",
        parent_version_id=networks.get_record(key).version.version_id,
    )


def _build_output_handover() -> NetworkHandover:
    prefix = "handover/job-1/0/output"
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
        run_values=ObjectKey(f"{prefix}/run_values.parquet"),
    )
    document = {
        "name": "baseline",
        "project_name": "acme",
        "framework_name": "pypsa",
        "status": "succeeded",
        "metadata": {},
        "timesteps": list(_SOLVED_TIMESTEPS),
        "parameters": [],
    }
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        connection.execute(
            "CREATE TABLE solved (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany(
            "INSERT INTO solved VALUES ('Generator', 'gas', 'p', ?, ?)", [(0, 1.0), (1, 2.0)]
        )
        connection.execute(f"COPY solved TO '{SERIES_URL}' (FORMAT PARQUET)")
        connection.execute(
            "CREATE TABLE run_values (kind VARCHAR, name VARCHAR, component_type VARCHAR, "
            "component_name VARCHAR, location VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.execute(f"COPY run_values TO '{RUN_VALUES_URL}' (FORMAT PARQUET)")
    return handover


def _build_network_with_three_buses() -> Network:
    network = Network(name="baseline", framework="pypsa")
    for index, (name, nominal) in enumerate([("east", 380.0), ("north", 220.0), ("west", 110.0)]):
        network.add_component("Bus", name, x=float(index), y=float(index), v_nom=nominal)
    return network


def _build_network_with_two_kinds_of_series() -> Network:
    network = Network(name="baseline", framework="pypsa")
    network.timesteps = ["t0", "t1", "t2", "t3"]
    network.add_component("Bus", "north")
    network.add_component("Load", "city", bus="north", p_set=[1.0, 2.0, 3.0, 6.0])
    network.add_component("Load", "works", bus="north", p_set=40.0)
    network.add_component(
        "Generator", "gas", bus="north", p_nom=100.0, p_max_pu=[0.1, 0.2, 0.3, 0.4]
    )
    return network


class TestTheSections:
    def test_each_attribute_answers_one_column_in_the_order_of_name(
        self, client: TestClient
    ) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        response = get(client, _columns_url(type="buses", attribute=["buses.v_nom", "buses.x"]))

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert list(body["types"]) == ["buses"]
        section = body["types"]["buses"]
        assert section["name"] == ["east", "north", "west"]
        assert section["columns"] == {"v_nom": [380.0, 220.0, 110.0], "x": [0.0, 1.0, 2.0]}
        assert section["total"] == 3
        assert (body["limit"], body["offset"]) == (None, 0)
        assert "aggregates" not in body

    def test_one_read_answers_a_section_for_each_type(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_two_kinds_of_series())

        # Act
        response = get(
            client,
            _columns_url(
                type=["buses", "loads", "generators", "stores"],
                attribute=["buses.v_nom", "loads.bus", "generators.p_nom"],
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        types = response.json()["types"]
        assert list(types) == ["buses", "loads", "generators", "stores"]
        assert types["loads"]["name"] == ["city", "works"]
        assert types["loads"]["columns"] == {"bus": ["north", "north"]}
        assert types["generators"]["columns"] == {"p_nom": [100.0]}
        assert types["stores"] == {"name": [], "columns": {}, "total": 0}

    def test_it_answers_what_list_components_answers_for_each_component(
        self, client: TestClient
    ) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        response = get(
            client,
            _columns_url(type="buses", attribute=["buses.carrier", "buses.v_nom", "buses.y"]),
        )

        # Assert
        assert response.status_code == 200, response.text
        items = get(client, components_url("buses")).json()["items"]
        for column, values in response.json()["types"]["buses"]["columns"].items():
            assert values == [item.get(column) for item in items], column

    def test_a_type_named_with_no_attribute_answers_its_names_alone(
        self, client: TestClient
    ) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        response = get(client, _columns_url(type="buses"))

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["buses"]
        assert section["name"] == ["east", "north", "west"]
        assert section["columns"] == {}


class TestWhatAValueAnswers:
    def test_an_attribute_held_as_a_series_answers_the_series_sentinel(
        self, client: TestClient
    ) -> None:
        # Arrange
        _save(_build_network_with_two_kinds_of_series())

        # Act
        response = get(client, _columns_url(type="loads", attribute="loads.p_set"))

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["loads"]
        assert section["name"] == ["city", "works"]
        assert section["columns"]["p_set"] == ["Series", 40.0]

    def test_a_series_and_an_attribute_the_component_lacks_are_told_apart(
        self, client: TestClient
    ) -> None:
        """The one null of a column says that the component holds no value, so a caller
        reading a column needs no second read to tell that case from a series."""
        # Arrange
        network = _build_network_with_two_kinds_of_series()
        network.add_component("Load", "spare", bus="north")
        _save(network)

        # Act
        response = get(client, _columns_url(type="loads", attribute="loads.p_set"))

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["loads"]
        assert section["name"] == ["city", "spare", "works"]
        assert section["columns"]["p_set"] == ["Series", None, 40.0]

    def test_an_attribute_held_as_a_curve_answers_the_curve_sentinel(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.add_component("Bus", "north")
        network.add_component("Generator", "wind", bus="north")
        generator = network.find_component("Generator", "wind")
        assert generator is not None
        generator.set_parameter(
            Parameter(
                attribute="capital_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 50.0),
                values=(900.0, 1400.0),
            )
        )
        network.add_component("Generator", "gas", bus="north")
        _save(network)

        # Act
        response = get(client, _columns_url(type="generators", attribute="generators.capital_cost"))

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["generators"]
        assert section["name"] == ["gas", "wind"]
        assert section["columns"]["capital_cost"] == [None, "Curve"]

    def test_an_attribute_held_as_a_constant_answers_its_one_number(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.add_component("Bus", "north")
        network.add_component("Load", "steady", bus="north")
        load = network.find_component("Load", "steady")
        assert load is not None
        load.set_parameter(
            Parameter(attribute="p_set", value_kind=ValueKind.CONSTANT, values=(40.0,))
        )
        _save(network)

        # Act
        response = get(client, _columns_url(type="loads", attribute="loads.p_set"))

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["types"]["loads"]["columns"]["p_set"] == [40.0]

    def test_a_number_that_is_not_finite_answers_the_sentinel_the_component_answers(
        self, client: TestClient
    ) -> None:
        """A column spells it as ``list_components`` spells it, so one stored value does
        not read as a number in one read and as a null in the other."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.add_component("Bus", "north")
        network.add_component("Generator", "gas", bus="north", p_nom_max=math.inf)
        _save(network)

        # Act
        response = get(client, _columns_url(type="generators", attribute="generators.p_nom_max"))

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["types"]["generators"]["columns"]["p_nom_max"] == ["Infinity"]
        items = get(client, components_url("generators")).json()["items"]
        assert [item.get("p_nom_max") for item in items] == ["Infinity"]

    def test_a_port_held_as_the_empty_text_answers_it_and_not_a_null(
        self, client: TestClient
    ) -> None:
        """As ``list_components`` answers it: an unconnected port the network stores is a
        text, and only a port the network does not store at all is a null."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component("Link", "electrolyser", bus0="elec", bus1="h2", bus2="heat")
        network.add_component("Link", "spur", bus0="elec", bus1="h2", bus2="")
        _save(network)

        # Act
        response = get(client, _columns_url(type="links", attribute="links.bus2"))

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["types"]["links"]["columns"] == {"bus2": ["heat", ""]}
        items = get(client, components_url("links")).json()["items"]
        assert [item.get("bus2") for item in items] == ["heat", ""]

    def test_a_value_whose_type_is_not_the_attribute_s_answers_a_null(
        self, client: TestClient
    ) -> None:
        """Numeric text included, because a map plots whatever number a column answers.
        ``test_network_map.py`` pinned this on the read that this one replaces."""
        # Arrange
        _store_unchecked(
            client,
            {"name": "north", "component_type": "Bus", "x": 9.5, "y": 53.1},
            {"name": "south", "component_type": "Bus", "x": "bad", "y": 48.1},
            {"name": "east", "component_type": "Bus", "x": True, "y": 50.0},
            {"name": "west", "component_type": "Bus", "x": "12", "y": 51.0},
        )

        # Act
        response = get(client, _columns_url(type="buses", attribute="buses.x"))

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["buses"]
        assert section["name"] == ["east", "north", "south", "west"]
        assert section["columns"]["x"] == [None, 9.5, None, None]


class TestAPortFamily:
    def test_each_port_a_component_connects_answers_a_column_of_its_own(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component("Link", "electrolyser", bus0="elec", bus1="h2", bus2="heat")
        network.add_component("Link", "interconnector", bus0="elec", bus1="h2")
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(type="links", attribute="links.bus0", port_family="links.bus"),
        )

        # Assert
        assert response.status_code == 200, response.text
        section = response.json()["types"]["links"]
        assert section["name"] == ["electrolyser", "interconnector"]
        assert section["columns"] == {
            "bus0": ["elec", "elec"],
            "bus2": ["heat", None],
        }

    def test_a_member_whose_value_is_false_or_zero_still_answers_a_column(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component(
            "Link",
            "electrolyser",
            bus0="elec",
            bus1="h2",
            bus2="heat",
            efficiency2=0.0,
            cyclic_delay2=False,
        )
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(
                type="links",
                port_family=["links.bus", "links.efficiency", "links.cyclic_delay"],
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["types"]["links"]["columns"] == {
            "bus2": ["heat"],
            "efficiency2": [0.0],
            "cyclic_delay2": [False],
        }

    def test_a_member_held_as_a_series_answers_a_column_and_its_aggregate(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = ["t0", "t1"]
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component(
            "Link", "electrolyser", bus0="elec", bus1="h2", bus2="heat", efficiency2=[1.0, 3.0]
        )
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(
                type="links", port_family=["links.bus", "links.efficiency"], aggregate="mean"
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["links"]["columns"] == {
            "bus2": ["heat"],
            "efficiency2": ["Series"],
        }
        assert body["aggregates"] == {"mean": {"links": {"efficiency2": {"electrolyser": 2.0}}}}

    def test_a_members_series_is_aggregated_beside_a_named_attribute(
        self, client: TestClient
    ) -> None:
        """The selection the warehouse reads must hold the family's members too, or naming
        one attribute narrows the scan past them."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = ["t0", "t1"]
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component(
            "Link",
            "electrolyser",
            bus0="elec",
            bus1="h2",
            bus2="heat",
            p_nom=5.0,
            efficiency2=[1.0, 3.0],
        )
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(
                type="links",
                attribute="links.p_nom",
                port_family=["links.bus", "links.efficiency"],
                aggregate="mean",
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["links"]["columns"]["efficiency2"] == ["Series"]
        assert body["aggregates"] == {"mean": {"links": {"efficiency2": {"electrolyser": 2.0}}}}

    def test_without_the_family_a_port_is_no_column(self, client: TestClient) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)
        network.add_component("Link", "electrolyser", bus0="elec", bus1="h2", bus2="heat")
        _save(network)

        # Act
        response = get(client, _columns_url(type="links", attribute="links.bus0"))

        # Assert
        assert response.status_code == 200, response.text
        assert list(response.json()["types"]["links"]["columns"]) == ["bus0"]


class TestTheAggregates:
    def test_a_series_answers_its_mean_beside_the_columns(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_two_kinds_of_series())

        # Act
        response = get(
            client, _columns_url(type="loads", attribute="loads.p_set", aggregate="mean")
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["loads"]["columns"]["p_set"] == ["Series", 40.0]
        assert body["aggregates"] == {"mean": {"loads": {"p_set": {"city": 3.0}}}}

    def test_one_read_answers_each_aggregate_it_names(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_two_kinds_of_series())

        # Act
        response = get(
            client,
            _columns_url(type="loads", attribute="loads.p_set", aggregate=["max", "min"]),
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["aggregates"] == {
            "max": {"loads": {"p_set": {"city": 6.0}}},
            "min": {"loads": {"p_set": {"city": 1.0}}},
        }

    def test_a_series_whose_attribute_is_not_read_is_not_aggregated(
        self, client: TestClient
    ) -> None:
        """The aggregate covers the attributes the columns read, so a series the read
        answers no column for is never scanned."""
        # Arrange
        _save(_build_network_with_two_kinds_of_series())

        # Act
        response = get(
            client,
            _columns_url(
                type=["loads", "generators"],
                attribute=["loads.p_set", "generators.p_nom"],
                aggregate="mean",
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["aggregates"] == {"mean": {"loads": {"p_set": {"city": 3.0}}}}

    def test_a_series_whose_attribute_only_another_type_named_is_not_aggregated(
        self, client: TestClient
    ) -> None:
        """The selection narrows by type and by attribute as two sets, so a generator's
        `p_set` is kept by a request that named `p_set` for loads alone."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = ["t0", "t1"]
        network.add_component("Bus", "north")
        network.add_component("Load", "city", bus="north", p_set=[1.0, 5.0])
        network.add_component("Generator", "gas", bus="north", p_nom=10.0, p_set=[2.0, 8.0])
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(
                type=["loads", "generators"],
                attribute=["loads.p_set", "generators.p_nom"],
                aggregate="mean",
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["aggregates"] == {"mean": {"loads": {"p_set": {"city": 3.0}}}}

    def test_a_page_answers_the_aggregates_of_its_own_components_alone(
        self, client: TestClient
    ) -> None:
        """A client that pages must be able to read `aggregates` against `name`."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = ["t0", "t1"]
        network.add_component("Bus", "north")
        for name, values in [("east", [1.0, 3.0]), ("north", [2.0, 4.0]), ("west", [5.0, 7.0])]:
            network.add_component("Load", name, bus="north", p_set=values)
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(
                type="loads", attribute="loads.p_set", aggregate="mean", limit=1, offset=1
            ),
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["loads"]["name"] == ["north"]
        assert body["aggregates"] == {"mean": {"loads": {"p_set": {"north": 3.0}}}}

    def test_an_aggregate_that_is_not_a_finite_number_answers_null(
        self, client: TestClient
    ) -> None:
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = ["t0", "t1"]
        network.add_component("Bus", "north")
        network.add_component("Load", "broken", bus="north", p_set=[math.nan, math.nan])
        _save(network)

        # Act
        response = get(
            client,
            _columns_url(type="loads", attribute="loads.p_set", aggregate=["mean", "min", "max"]),
        )

        # Assert
        assert response.status_code == 200, response.text
        aggregates = response.json()["aggregates"]
        for aggregate in ("mean", "min", "max"):
            assert aggregates[aggregate]["loads"]["p_set"] == {"broken": None}, aggregate

    def test_a_network_holding_no_series_answers_no_aggregate(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        response = get(
            client, _columns_url(type="buses", attribute="buses.v_nom", aggregate="mean")
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["aggregates"] == {}


class TestAnAttributeASolveWrote:
    def test_it_answers_the_series_sentinel_and_its_aggregate(self, client: TestClient) -> None:
        """A solve's series is absent from the document's own index, so a read that names
        one asks for the index of what the solve wrote as well."""
        # Arrange
        _save_solved_generator()

        # Act
        response = get(
            client, _columns_url(type="generators", attribute="generators.p", aggregate="mean")
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["generators"]["columns"]["p"] == ["Series"]
        assert body["aggregates"] == {"mean": {"generators": {"p": {"gas": 1.5}}}}

    def test_it_answers_a_null_before_a_solve_writes_one(self, client: TestClient) -> None:
        """A null still means the component holds no value of the attribute."""
        # Arrange
        network = Network(name="baseline", framework="pypsa")
        network.add_component("Bus", "north")
        network.add_component("Generator", "gas", bus="north", p_nom=10.0)
        _save(network)

        # Act
        response = get(
            client, _columns_url(type="generators", attribute="generators.p", aggregate="mean")
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["generators"]["columns"]["p"] == [None]
        assert body["aggregates"] == {}


class TestThePage:
    def test_limit_and_offset_cut_each_type_and_total_counts_them_all(
        self, client: TestClient
    ) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        response = get(
            client, _columns_url(type="buses", attribute="buses.v_nom", limit=1, offset=1)
        )

        # Assert
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["types"]["buses"]["name"] == ["north"]
        assert body["types"]["buses"]["columns"] == {"v_nom": [220.0]}
        assert body["types"]["buses"]["total"] == 3
        assert (body["limit"], body["offset"]) == (1, 1)


class TestCaching:
    def test_a_matching_if_none_match_answers_304(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_three_buses())
        url = _columns_url(type="buses", attribute="buses.v_nom")
        first = get(client, url)

        # Act
        second = client.get(url, headers={"If-None-Match": first.headers["ETag"]})

        # Assert
        assert first.status_code == 200, first.text
        assert first.headers["Cache-Control"] == "no-cache"
        assert second.status_code == 304
        assert second.headers["ETag"] == first.headers["ETag"]

    def test_a_conditional_request_still_refuses_an_attribute_no_type_declares(
        self, client: TestClient
    ) -> None:
        """`If-None-Match: *` matches any stored version, so the refusal must come first."""
        # Arrange
        _save(_build_network_with_three_buses())
        url = _columns_url(type="buses", attribute="buses.wobble")

        # Act
        response = client.get(url, headers={"If-None-Match": "*"})

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"].endswith("unknown-attribute")

    @pytest.mark.parametrize(
        "other",
        [
            {"type": "buses", "attribute": ["buses.v_nom", "buses.x"]},
            {"type": ["buses", "loads"], "attribute": "buses.v_nom"},
            {"type": "buses", "attribute": "buses.v_nom", "aggregate": "mean"},
            {"type": "buses", "attribute": "buses.v_nom", "limit": 1},
        ],
        ids=["an attribute", "a type", "an aggregate", "a page"],
    )
    def test_two_selections_of_one_version_answer_two_etags(
        self, client: TestClient, other: dict[str, Any]
    ) -> None:
        # Arrange
        _save(_build_network_with_three_buses())

        # Act
        one = get(client, _columns_url(type="buses", attribute="buses.v_nom"))
        another = get(client, _columns_url(**other))

        # Assert
        assert one.json()["version_id"] == another.json()["version_id"]
        assert one.headers["ETag"] != another.headers["ETag"]

    def test_a_named_version_is_not_kept_for_good(self, client: TestClient) -> None:
        # Arrange
        _save(_build_network_with_three_buses())
        version = get(client, _columns_url(type="buses")).json()["version_id"]

        # Act
        response = get(client, _columns_url(type="buses", version=version))

        # Assert
        assert response.status_code == 200, response.text
        # The framework can move the body while the version stays, so naming a version
        # does not promise a body that never moves.
        assert response.headers["Cache-Control"] == "no-cache"


class TestTheRefusals:
    @pytest.mark.parametrize(
        "query",
        [
            {"type": "widgets"},
            {"type": "buses", "attribute": "v_nom"},
            {"type": "buses", "attribute": "loads.p_set"},
            {"type": "buses", "port_family": "links.bus"},
        ],
        ids=["an unknown type", "an unqualified attribute", "another type", "another family"],
    )
    def test_a_name_that_names_no_type_this_read_answers_is_refused(
        self, client: TestClient, query: dict[str, Any]
    ) -> None:
        # Arrange
        create_project(client)
        create_network(client)

        # Act
        response = get(client, _columns_url(**query))

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/unknown-component-type"

    def test_an_attribute_the_type_has_not_got_answers_422(self, client: TestClient) -> None:
        # Arrange
        create_project(client)
        create_network(client)

        # Act
        response = get(
            client, _columns_url(type="buses", attribute=["buses.v_nom", "buses.wobble"])
        )

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/unknown-attribute"

    def test_a_port_family_the_type_has_not_got_answers_422(self, client: TestClient) -> None:
        # Arrange
        create_project(client)
        create_network(client)

        # Act
        response = get(client, _columns_url(type="links", port_family="links.wobble"))

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/unknown-attribute"

    def test_an_aggregate_the_api_does_not_offer_answers_422(self, client: TestClient) -> None:
        # Arrange
        create_project(client)
        create_network(client)

        # Act
        response = get(client, _columns_url(type="buses", aggregate="median"))

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/validation-failed"

    def test_a_read_naming_no_type_is_refused(self, client: TestClient) -> None:
        # Arrange
        create_project(client)
        create_network(client)

        # Act
        response = get(client, f"{network_url()}/components:columns")

        # Assert
        assert response.status_code == 422, response.text
        assert response.json()["type"] == "/problems/validation-failed"

    @pytest.mark.parametrize(
        ("network", "version", "slug"),
        [("missing", None, "network-not-found"), ("baseline", "missing", "version-not-found")],
        ids=["network", "version"],
    )
    def test_a_missing_network_or_version_answers_404(
        self, client: TestClient, network: str, version: str | None, slug: str
    ) -> None:
        # Arrange
        create_project(client)
        create_network(client)
        url = f"/api/projects/acme/networks/{network}/components:columns?type=buses"

        # Act
        response = get(client, url if version is None else f"{url}&version={version}")

        # Assert
        assert response.status_code == 404, response.text
        assert response.json()["type"] == f"/problems/{slug}"
