from __future__ import annotations

import json
from typing import Any

from tz_ps_models import ComponentKey, ObjectKey
from tz_ps_ports import NetworkHandover
from tz_ps_solver_support import read_input_document
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

# No framework is registered under this name, so the model holds generic components and
# these tests need no framework package.
_FRAMEWORK = "unregistered-framework"

_PARQUET_TAGGED = {
    "component_type": "Load",
    "component_name": "load_1",
    "attribute": "p_set",
    "form": "parquet",
    "length": 3,
}


def _document(parameters: list[dict[str, Any]]) -> dict[str, Any]:
    """A handover topology document: a network document whose every series left it."""
    return {
        "name": "example-1",
        "framework_name": _FRAMEWORK,
        "project_name": "",
        "status": "not_run",
        "metadata": {},
        "timesteps": ["h0", "h1", "h2"],
        "components": [
            {"component_type": "Bus", "name": "zone_1"},
            {"component_type": "Load", "name": "load_1", "bus": "zone_1"},
            {"component_type": "Generator", "name": "gen_1", "bus": "zone_1"},
        ],
        "parameters": parameters,
    }


def _handover_of(document: dict[str, Any]) -> NetworkHandover:
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("in/topology.json"),
        series=ObjectKey("in/series.parquet"),
    )
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(document).encode("utf-8"))
    return handover


def test_the_model_carries_the_documents_components() -> None:
    read = read_input_document(_handover_of(_document([_PARQUET_TAGGED])))

    assert {(component.component_type, component.name) for component in read.model.components} == {
        ("Bus", "zone_1"),
        ("Generator", "gen_1"),
        ("Load", "load_1"),
    }


def test_the_timesteps_are_the_documents_labels() -> None:
    read = read_input_document(_handover_of(_document([])))

    assert read.timesteps == ["h0", "h1", "h2"]


def test_a_document_with_no_timesteps_answers_an_empty_list() -> None:
    document = _document([])
    del document["timesteps"]

    assert read_input_document(_handover_of(document)).timesteps == []


def test_an_entry_holding_no_values_is_left_out() -> None:
    """Its numbers are in the parquet object, which the wide frames read."""
    read = read_input_document(_handover_of(_document([_PARQUET_TAGGED])))

    load = read.model.find_component(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    assert load.parameters == ()


def test_a_field_the_solver_does_not_know_is_dropped() -> None:
    """The allow list is what stops a warehouse tag added later failing every solve."""
    constant = {
        "component_type": "Generator",
        "component_name": "gen_1",
        "attribute": "marginal_cost",
        "value_kind": "constant",
        "values": [10.0],
        "invented_by_a_later_warehouse": "whatever",
    }

    read = read_input_document(_handover_of(_document([constant])))

    generator = read.model.find_component(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert [parameter.attribute for parameter in generator.parameters] == ["marginal_cost"]
    assert generator.parameters[0].values == (10.0,)
