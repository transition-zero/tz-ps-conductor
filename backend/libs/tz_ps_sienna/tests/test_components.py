from __future__ import annotations

import json

import pytest
from pydantic import ValidationError
from tz_ps_models import Parameter
from tz_ps_sienna import ReadSystem, SiennaFramework


def test_writing_an_output_is_refused_as_an_output() -> None:
    with pytest.raises(ValidationError) as refused:
        SiennaFramework().build_component(
            {"component_type": "ThermalStandard", "name": "gas-1", "active_power_dispatch": [1.0]}
        )

    assert [(e["loc"], e["msg"]) for e in refused.value.errors()] == [
        (("active_power_dispatch",), "is an output, which only a solve writes")
    ]


def test_a_component_holding_a_solved_output_still_takes_an_input() -> None:
    # Arrange
    component = SiennaFramework().build_component(
        {"component_type": "ThermalStandard", "name": "gas-1", "active_power": 100.0}
    )
    component.set_parameter(
        Parameter(attribute="active_power_dispatch", values=(1.0, 2.0)), check_capability=False
    )

    # Act
    component.active_power = 120.0

    # Assert
    assert component.metadata["active_power"] == 120.0


@pytest.mark.parametrize(
    ("attribute", "value", "message"),
    [
        ("cost[name=a]", 1.0, "Extra inputs are not permitted"),
        (
            "series[name=a b]",
            [1.0],
            "Value error, attribute 'series[name=a b]' is not series-capable for this component",
        ),
        ("series[name=demand]", 1.0, "holds a series, one value per timestep"),
    ],
    ids=["another family", "a label with a space", "a constant"],
)
def test_a_name_outside_the_series_family_or_a_constant_on_one_is_refused(
    attribute: str, value: object, message: str
) -> None:
    with pytest.raises(ValidationError) as refused:
        SiennaFramework().build_component(
            {"component_type": "PowerLoad", "name": "load-1", attribute: value}
        )

    assert [(e["loc"], e["msg"]) for e in refused.value.errors()] == [((attribute,), message)]


def test_a_series_family_member_is_held_beside_its_constant() -> None:
    load = SiennaFramework().build_component(
        {
            "component_type": "PowerLoad",
            "name": "load-1",
            "max_active_power": 100.0,
            "series[name=max_active_power]": [0.5, 0.6],
        }
    )

    assert load.find_value("max_active_power") == 100.0
    series = load.find_value("series[name=max_active_power]")
    assert not isinstance(series, float | None)
    assert series.tolist() == [0.5, 0.6]


def test_a_structured_value_is_flattened_at_import() -> None:
    cost = {"cost_type": "THERMAL", "fixed": 1.0, "start_up": 0.0, "shut_down": 0.0}
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "north", "number": 1}],
            "ThermalStandard": [
                {
                    "id": 7,
                    "name": "gas-1",
                    "bus": 1,
                    "active_power_limits": {"min": 50.0, "max": 400.0},
                    "operation_cost": cost,
                }
            ],
        },
    }

    model = SiennaFramework().import_network(ReadSystem(document=document), name="flat")

    held = next(c for c in model.components if c.name == "gas-1").metadata
    assert (held["active_power_limits_min"], held["active_power_limits_max"]) == (50.0, 400.0)
    assert held["operation_cost"] == json.dumps(cost, sort_keys=True, separators=(",", ":"))


def test_a_null_pair_imports_with_no_value() -> None:
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "north", "number": 1}],
            "ThermalStandard": [
                {"id": 7, "name": "gas-1", "bus": 1, "reactive_power_limits": None}
            ],
        },
    }

    model = SiennaFramework().import_network(ReadSystem(document=document), name="null")

    held = next(c for c in model.components if c.name == "gas-1").metadata
    assert not {"reactive_power_limits", "reactive_power_limits_min"} & set(held)
    assert held["bus"] == "north"


def test_an_arc_and_a_circuit_are_named_from_their_sienna_ids() -> None:
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "north", "number": 1}, {"id": 3, "name": "south"}],
            "Arc": [{"id": 2, "from_id": 1, "to_id": 3}],
            "TransformerCircuit": [{"id": 4, "arc": 2}],
            "TwoWindingTransformer": [{"id": 5, "name": "t-1", "circuit": 4}],
        },
    }

    model = SiennaFramework().import_network(ReadSystem(document=document), name="names")

    held = {(c.component_type, c.name): c.metadata for c in model.components}
    assert held[("Arc", "arc-2")]["to_id"] == "south"
    assert held[("TransformerCircuit", "transformer-circuit-4")]["arc"] == "arc-2"
    assert held[("TwoWindingTransformer", "t-1")]["circuit"] == "transformer-circuit-4"


def test_another_modelled_component_with_no_name_is_refused_at_import() -> None:
    document = {
        "schema_version": "0.2.0",
        "components": {"ACBus": [{"id": 1, "number": 1}]},
    }

    with pytest.raises(ValueError, match="ACBus 1 has no name"):
        SiennaFramework().import_network(ReadSystem(document=document), name="nameless")


def test_a_reference_is_held_as_the_name_of_the_component_it_names() -> None:
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "north", "number": 1}],
            "ThermalStandard": [{"id": 7, "name": "gas-1", "bus": 1}],
        },
    }

    model = SiennaFramework().import_network(ReadSystem(document=document), name="names")

    assert {c.name: c.metadata.get("bus") for c in model.components} == {
        "north": None,
        "gas-1": "north",
    }
    assert model.id_counters == {"sienna": 7}
