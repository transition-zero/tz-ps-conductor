from __future__ import annotations

import json
from typing import Any

import pytest
from tz_ps_models import NetworkModel
from tz_ps_sienna import SiennaFramework


def _model(component_type: str, **attributes: Any) -> NetworkModel:
    framework = SiennaFramework()
    model = NetworkModel(name="rules", framework_name="Sienna")
    model.set_components(
        [framework.build_component({"component_type": component_type, "name": "x", **attributes})]
    )
    return model


def _problems(model: NetworkModel) -> list[tuple[str, str]]:
    return [(p.attribute, p.message) for p in SiennaFramework().list_network_problems(model)]


@pytest.mark.parametrize("attribute", ["rating_b", "rating_c"])
def test_a_negative_secondary_rating_is_reported(attribute: str) -> None:
    model = _model("Line", rating=100.0, **{attribute: -1.0})

    assert _problems(model) == [(attribute, "is negative")]


@pytest.mark.parametrize("attribute", ["rating_b", "rating_c"])
def test_a_zero_or_absent_secondary_rating_is_not_reported(attribute: str) -> None:
    assert _problems(_model("Line", rating=100.0, **{attribute: 0.0})) == []
    assert _problems(_model("Line", rating=100.0)) == []


def test_a_pair_with_one_leaf_set_is_incomplete() -> None:
    model = _model("ThermalStandard", active_power_limits_min=50.0)

    assert _problems(model) == [
        (
            "active_power_limits_max",
            "is not set, but active_power_limits_min is, so active_power_limits is incomplete",
        )
    ]


_THERMAL_COST = {
    "cost_type": "THERMAL",
    "fixed": 0.0,
    "shut_down": 0.0,
    "start_up": 0.0,
    "variable_operation_cost": {
        "variable_cost_type": "COST",
        "value_curve": {
            "curve_type": "INPUT_OUTPUT",
            "function_data": {
                "function_type": "LINEAR",
                "proportional_term": 20.0,
                "constant_term": 0.0,
            },
        },
    },
}


def test_a_valid_operation_cost_is_not_reported() -> None:
    model = _model("ThermalStandard", operation_cost=json.dumps(_THERMAL_COST))

    assert _problems(model) == []


@pytest.mark.parametrize(
    ("held", "starts"),
    [
        ("{not json", "is not JSON: "),
        (json.dumps({**_THERMAL_COST, "fixed": "free"}), "is not a valid ThermalGenerationCost: "),
        (json.dumps({"cost_type": "STORAGE"}), "is not a valid operation cost: "),
    ],
    ids=["unparsable", "invalid", "another type's"],
)
def test_an_operation_cost_that_does_not_fit_its_schema_is_reported(held: str, starts: str) -> None:
    problems = _problems(_model("ThermalStandard", operation_cost=held))

    assert [attribute for attribute, _ in problems] == ["operation_cost"]
    assert problems[0][1].startswith(starts), problems


def _transformer_model(circuit_base: float | None, circuit: str = "c") -> NetworkModel:
    framework = SiennaFramework()
    model = NetworkModel(name="rules", framework_name="Sienna")
    circuit_attributes: dict[str, Any] = {"rating": 1.0, "power_units": "NATURAL_UNITS"}
    if circuit_base is not None:
        circuit_attributes["base_power"] = circuit_base
    model.set_components(
        [
            framework.build_component(
                {"component_type": "TransformerCircuit", "name": "c", **circuit_attributes}
            ),
            framework.build_component(
                {
                    "component_type": "TwoWindingTransformer",
                    "name": "t",
                    "circuit": circuit,
                    "admittance_units": "COMPONENT_BASE",
                }
            ),
        ]
    )
    return model


def test_a_transformer_takes_its_base_power_from_its_circuit() -> None:
    assert _problems(_transformer_model(100.0)) == []


@pytest.mark.parametrize(
    ("circuit_base", "circuit", "says"),
    [
        (None, "c", "whose base_power is missing"),
        (0.0, "c", "whose base_power is not positive"),
        (100.0, "elsewhere", "which the network does not hold"),
    ],
    ids=["no circuit base", "zero circuit base", "no circuit"],
)
def test_a_transformer_with_no_circuit_base_is_reported_at_its_circuit(
    circuit_base: float | None, circuit: str, says: str
) -> None:
    problems = _problems(_transformer_model(circuit_base, circuit))

    transformer = [(a, m) for a, m in problems if a == "circuit"]
    assert len(transformer) == 1, problems
    message = transformer[0][1]
    assert says in message, message
    assert "admittance_units is COMPONENT_BASE" in message, message
    assert "the circuit's base_power is the device base" in message, message
    assert "base_power" not in [a for a, _ in problems], problems


def test_an_operational_flow_limit_with_absent_leaves_is_not_reported_negative() -> None:
    model = _model(
        "Line",
        rating=100.0,
        operational_flow_limit_from_to_min=0.0,
        operational_flow_limit_from_to_max=90.0,
        operational_flow_limit_to_from_min=0.0,
        operational_flow_limit_to_from_max=90.0,
    )

    assert _problems(model) == []
