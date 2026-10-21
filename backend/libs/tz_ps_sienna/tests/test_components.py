from __future__ import annotations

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


def test_a_modelled_component_with_no_name_is_refused_at_import() -> None:
    document = {
        "schema_version": "0.2.0",
        "components": {
            "ACBus": [{"id": 1, "name": "north", "number": 1}],
            "Arc": [{"id": 2, "from_id": 1, "to_id": 1}],
        },
    }

    with pytest.raises(ValueError, match="Arc 2 has no name"):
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
