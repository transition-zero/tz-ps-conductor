from __future__ import annotations

from typing import Any

import pytest
from tz_ps_models import DimensionLabel, NetworkDimension, NetworkModel, Parameter, ValueKind
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework

_TIMESTEPS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00")

_SET_POINT_HOLDERS: dict[str, dict[str, Any]] = {
    "Generator": {"bus": "zone"},
    "StorageUnit": {"bus": "zone"},
    "Store": {"bus": "zone"},
    "Link": {"bus0": "zone", "bus1": "other"},
    "Process": {"bus0": "zone", "bus1": "other"},
}


def _build_network(*components: dict[str, Any]) -> NetworkModel:
    framework = PyPSAFramework()
    model = NetworkModel(name="n", framework_name=FRAMEWORK_NAME, timesteps=_TIMESTEPS)
    for bus in ("zone", "other"):
        model.add_or_replace(framework.build_component({"component_type": "Bus", "name": bus}))
    model.add_or_replace(
        framework.build_component(
            {"component_type": "Load", "name": "demand", "bus": "zone", "p_set": 30.0}
        )
    )
    for component in components:
        model.add_or_replace(framework.build_component(component))
    return model


def _list_warning_types(model: NetworkModel, method: str = "optimize") -> list[str]:
    framework = PyPSAFramework()
    return [
        warning.type
        for warning in framework.list_method_warnings(framework.get_method(method), model)
    ]


@pytest.mark.parametrize("component_type", sorted(_SET_POINT_HOLDERS))
@pytest.mark.parametrize(
    "p_set",
    [25.0, [25.0, 30.0], [float("nan"), float("nan")]],
    ids=["constant", "series", "all-nan-series"],
)
def test_optimise_warns_dispatch_fixed_for_a_held_set_point(
    component_type: str, p_set: float | list[float]
) -> None:
    # Arrange
    model = _build_network(
        {
            "component_type": component_type,
            "name": "asset",
            **_SET_POINT_HOLDERS[component_type],
            "p_set": p_set,
        }
    )

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == ["dispatch_fixed"]


@pytest.mark.parametrize("component_type", sorted(_SET_POINT_HOLDERS))
def test_optimise_does_not_warn_for_an_unset_or_nan_set_point(component_type: str) -> None:
    # Arrange
    model = _build_network(
        {
            "component_type": component_type,
            "name": "unset",
            **_SET_POINT_HOLDERS[component_type],
        },
        {
            "component_type": component_type,
            "name": "nan",
            **_SET_POINT_HOLDERS[component_type],
            "p_set": float("nan"),
        },
    )

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == []


def test_optimise_does_not_warn_for_a_load_set_point_alone() -> None:
    # Arrange
    model = _build_network()

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == []


def test_power_flow_does_not_warn_for_a_held_set_point() -> None:
    # Arrange
    model = _build_network(
        {"component_type": "Generator", "name": "gas", "bus": "zone", "p_set": 25.0}
    )

    # Act
    types = _list_warning_types(model, "pf")

    # Assert
    assert types == []


@pytest.mark.parametrize(
    ("value", "expected"),
    [(25.0, ["dispatch_fixed"]), (float("nan"), [])],
    ids=["numeric", "nan"],
)
def test_optimise_reads_a_constant_set_point_held_as_a_parameter(
    value: float, expected: list[str]
) -> None:
    # Arrange
    model = _build_network(
        {"component_type": "Generator", "name": "gas", "bus": "zone"},
    )
    model.list_components("Generator")[-1].set_parameter(
        Parameter(attribute="p_set", value_kind=ValueKind.CONSTANT, values=[value])
    )

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == expected


@pytest.mark.parametrize(
    ("member", "expected"),
    [
        (
            Parameter(
                attribute="p_set[scenario=high]", value_kind=ValueKind.CONSTANT, values=[25.0]
            ),
            ["dispatch_fixed"],
        ),
        (
            Parameter(
                attribute="p_set[scenario=high]",
                value_kind=ValueKind.CONSTANT,
                values=[float("nan")],
            ),
            [],
        ),
        (Parameter(attribute="p_set[scenario=high]", values=[25.0, 30.0]), ["dispatch_fixed"]),
        (
            Parameter(attribute="p_set[scenario=high]", values=[float("nan"), float("nan")]),
            ["dispatch_fixed"],
        ),
    ],
    ids=["constant", "nan-constant", "series", "all-nan-series"],
)
def test_optimise_reads_a_set_point_that_only_a_stochastic_scenario_holds(
    member: Parameter, expected: list[str]
) -> None:
    # Arrange
    model = _build_network(
        {"component_type": "Generator", "name": "gas", "bus": "zone"},
    )
    model.list_components("Generator")[-1].set_parameter(member, check_capability=False)

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == expected


_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.4, 0.6)},
)


def _build_network_with_a_member(component_type: str, attribute: str) -> NetworkModel:
    branch = {"bus0": "zone", "bus1": "other", "x": 0.1, "s_nom": 1.0}
    model = _build_network(
        {"component_type": "LineType", "name": "cable", "f_nom": 50.0, "x_per_length": 0.3},
        {"component_type": "TransformerType", "name": "unit", "f_nom": 50.0, "s_nom": 1.0},
        {"component_type": "Line", "name": "tie", "type": "cable", **branch},
        {"component_type": "Transformer", "name": "step", "type": "unit", **branch},
    )
    model.set_dimensions([_SCENARIOS])
    model.list_components(component_type)[-1].set_parameter(
        Parameter(
            attribute=f"{attribute}[scenario=high]", value_kind=ValueKind.CONSTANT, values=[2.0]
        ),
        check_capability=False,
    )
    return model


@pytest.mark.parametrize("component_type", ["Line", "Transformer"])
def test_a_stochastic_scenario_member_of_a_typed_branch_is_no_standard_type_warning(
    component_type: str,
) -> None:
    # Arrange
    model = _build_network_with_a_member(component_type, "s_nom")

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == []


@pytest.mark.parametrize(
    ("component_type", "attribute"),
    [("LineType", "x_per_length"), ("TransformerType", "vsc")],
)
def test_optimise_warns_of_a_standard_type_that_a_stochastic_scenario_holds_for_itself(
    component_type: str, attribute: str
) -> None:
    # Arrange
    model = _build_network_with_a_member(component_type, attribute)

    # Act
    types = _list_warning_types(model)

    # Assert
    assert types == ["standard_type_by_stochastic_scenario"]
