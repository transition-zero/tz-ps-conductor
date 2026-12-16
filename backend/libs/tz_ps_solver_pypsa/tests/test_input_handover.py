from __future__ import annotations

import importlib.util
import json
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401 -- registers the PyPSA framework so model_validate can build components
from tz_ps_models import SERIES_COLUMNS, Framework, ObjectKey
from tz_ps_ports import NetworkHandover
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_solver_pypsa._input_handover import read_input_handover
from tz_ps_solver_support import open_connection
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

requires_pypsa = pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is None, reason="pypsa runtime required"
)

Row = tuple[str, str, str, int, float]


def _document(parameters: list[dict[str, Any]]) -> dict[str, Any]:
    """A handover topology document: a network document whose every series left it."""
    return {
        "name": "example-1",
        "framework_name": FRAMEWORK_NAME,
        "project_name": "",
        "status": "not_run",
        "metadata": {},
        "timesteps": ["h0", "h1", "h2"],
        "components": [
            {"component_type": "Bus", "name": "zone_1"},
            {"component_type": "Load", "name": "load_1", "bus": "zone_1"},
            {
                "component_type": "Generator",
                "name": "gen_1",
                "bus": "zone_1",
                "p_nom": 2000.0,
                "marginal_cost": 10.0,
            },
        ],
        "parameters": parameters,
    }


def _handover_of(document: dict[str, Any], rows: list[Row]) -> NetworkHandover:
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    with open_connection(handover, None) as connection:
        connection.execute(
            "CREATE TABLE series (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        if rows:
            connection.executemany(
                f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})", rows
            )
        connection.execute("COPY (SELECT * FROM series) TO 'handover://series' (FORMAT PARQUET)")
    return handover


_LOAD_SERIES: list[Row] = [
    ("Load", "load_1", "p_set", step, value) for step, value in enumerate((100.0, 200.0, 150.0))
]

_PARQUET_TAGGED = {
    "component_type": "Load",
    "component_name": "load_1",
    "attribute": "p_set",
    "form": "parquet",
    "length": 3,
}


@requires_pypsa
def test_the_network_carries_the_documents_structure() -> None:
    read = read_input_handover(_handover_of(_document([_PARQUET_TAGGED]), _LOAD_SERIES), None)

    assert list(read.network.buses.index) == ["zone_1"]
    assert read.network.generators.at["gen_1", "p_nom"] == 2000.0


@requires_pypsa
def test_the_network_carries_the_documents_timesteps() -> None:
    read = read_input_handover(_handover_of(_document([_PARQUET_TAGGED]), _LOAD_SERIES), None)

    assert list(read.network.snapshots) == ["h0", "h1", "h2"]


@requires_pypsa
def test_a_series_arrives_from_the_parquet_and_not_from_the_document() -> None:
    read = read_input_handover(_handover_of(_document([_PARQUET_TAGGED]), _LOAD_SERIES), None)

    varying = read.network.components["Load"].dynamic["p_set"]["load_1"]
    assert [float(value) for value in varying] == pytest.approx([100.0, 200.0, 150.0])


@requires_pypsa
def test_a_field_the_solver_does_not_know_is_dropped() -> None:
    """The allow list is what stops a warehouse tag added later failing every solve."""
    constant = {
        "component_type": "Generator",
        "component_name": "gen_1",
        "attribute": "p_nom_opt",
        "value_kind": "constant",
        "values": [500.0],
        "invented_by_a_later_warehouse": "whatever",
    }

    # Solved, because the carrier attribute is an output: a document reporting `not_run`
    # while it holds a solve's number is a state the model refuses to read back.
    document = _document([constant, _PARQUET_TAGGED])
    document["status"] = "succeeded"

    read = read_input_handover(_handover_of(document, _LOAD_SERIES), None)

    assert read.network.generators.at["gen_1", "p_nom_opt"] == 500.0


@requires_pypsa
def test_a_curve_arrives_as_a_curve() -> None:
    """Sent as a list of its y values a curve reads back as a per-timestep series, and
    the solve then answers on numbers that meant breakpoints."""
    curve = {
        "component_type": "Generator",
        "component_name": "gen_1",
        "attribute": "marginal_cost",
        "value_kind": "curve",
        "x_values": [0.0, 1.0],
        "values": [0.0, 10.0],
    }

    read = read_input_handover(
        _handover_of(_document([curve, _PARQUET_TAGGED]), _LOAD_SERIES), None
    )

    assert read.network.components["Generator"].has_piecewise("marginal_cost")


@requires_pypsa
def test_a_network_with_no_series_needs_no_row() -> None:
    read = read_input_handover(_handover_of(_document([]), []), None)

    assert list(read.network.loads.index) == ["load_1"]


@requires_pypsa
def test_the_model_is_answered_alongside_the_network() -> None:
    """build_solved_network asks the model which attribute the framework calls an output, so
    the document is read once and both halves come back."""
    read = read_input_handover(_handover_of(_document([_PARQUET_TAGGED]), _LOAD_SERIES), None)

    assert read.model.name == "example-1"
    # Compared through the registry, which tidies a name, rather than by spelling.
    assert Framework.get(read.model.framework_name) is Framework.get(FRAMEWORK_NAME)


@requires_pypsa
def test_a_series_member_arrives_as_the_series_of_its_stochastic_scenario() -> None:
    # Arrange
    document = _document(
        [_PARQUET_TAGGED, {**_PARQUET_TAGGED, "attribute": "p_set[scenario=high]"}]
    )
    document["dimensions"] = [
        {
            "name": "scenario",
            "labels": [{"key": "low", "name": "Low"}, {"key": "high", "name": "High"}],
            "data": {"weight": [0.4, 0.6]},
        }
    ]
    member: list[Row] = [
        ("Load", "load_1", "p_set[scenario=high]", step, value)
        for step, value in enumerate((300.0, 400.0, 350.0))
    ]

    # Act
    read = read_input_handover(_handover_of(document, _LOAD_SERIES + member), None)

    # Assert
    held = read.network.loads_t.p_set
    assert {column: held[column].tolist() for column in held.columns} == {
        ("Low", "load_1"): [100.0, 200.0, 150.0],
        ("High", "load_1"): [300.0, 400.0, 350.0],
    }
