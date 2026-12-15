from __future__ import annotations

from typing import Any, Final

import pytest
from tz_ps_models import CarriedAsset, ComponentKey, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework

_FRAMEWORK: Final = PyPSAFramework()
_BUSES: Final = {"bus": "bus", "bus0": "bus", "bus1": "bus"}
_CAPACITY_BY_TYPE: Final = {
    "Generator": "p_nom",
    "Line": "s_nom",
    "Link": "p_nom",
    "Process": "p_nom",
    "StorageUnit": "p_nom",
    "Store": "e_nom",
    "Transformer": "s_nom",
}
_PASSIVE_BRANCH_TYPES: Final = frozenset({"Line", "Transformer"})


def _build_asset(component_type: str, name: str, **attributes: Any) -> dict[str, Any]:
    required = _FRAMEWORK.get_component_type(component_type).parameter_types
    buses = {
        parameter.name: _BUSES[parameter.name]
        for parameter in required
        if parameter.required and parameter.name in _BUSES
    }
    return {"component_type": component_type, "name": name, **buses, **attributes}


def _build_network(*assets: dict[str, Any]) -> NetworkModel:
    components = [{"component_type": "Bus", "name": "bus"}, *assets]
    return NetworkModel.model_validate(
        {"name": "years", "framework_name": FRAMEWORK_NAME, "components": components}
    )


def _build_solved_network(
    assets: list[dict[str, Any]], solved_capacities: dict[ComponentKey, float]
) -> NetworkModel:
    document = _build_network(*assets).model_dump()
    document["status"] = "succeeded"
    document["parameters"] += [
        {
            "component_type": key.component_type,
            "component_name": key.name,
            "attribute": f"{_CAPACITY_BY_TYPE[key.component_type]}_opt",
            "value_kind": "constant",
            "values": [capacity],
        }
        for key, capacity in solved_capacities.items()
    ]
    return NetworkModel.model_validate(document)


def test_pypsa_supports_build_years() -> None:
    assert _FRAMEWORK.supports_build_years is True


@pytest.mark.parametrize(
    ("year", "is_retired"),
    [(2024, True), (2025, False), (2029, False), (2030, True)],
    ids=["before-its-build-year", "in-its-build-year", "in-its-last-year", "after-its-life"],
)
def test_an_asset_is_available_from_its_build_year_until_its_lifetime_ends(
    year: int, is_retired: bool
) -> None:
    # Arrange
    network = _build_network(_build_asset("Generator", "gas", build_year=2025, lifetime=5))

    # Act
    retired = _FRAMEWORK.list_retired_assets(network, year)

    # Assert
    assert retired == ([ComponentKey("gas", "Generator")] if is_retired else [])


def test_an_unset_build_year_reads_as_0_and_an_unset_lifetime_as_infinity() -> None:
    # Arrange
    network = _build_network(
        _build_asset("Generator", "from-year-0", lifetime=2026.0),
        _build_asset("Generator", "for-ever", build_year=2025),
        _build_asset("Generator", "always"),
        _build_asset("Generator", "until-2025", lifetime=2025.0),
    )

    # Act
    retired = _FRAMEWORK.list_retired_assets(network, 2025)

    # Assert
    assert retired == [ComponentKey("until-2025", "Generator")]


@pytest.mark.parametrize("component_type", sorted(_CAPACITY_BY_TYPE))
def test_each_asset_type_retires_a_fixed_asset_and_keeps_an_asset_that_a_solve_can_build(
    component_type: str,
) -> None:
    # Arrange
    extendable = f"{_CAPACITY_BY_TYPE[component_type]}_extendable"
    lived = {"build_year": 2000, "lifetime": 1.0}
    network = _build_network(
        _build_asset(component_type, "fixed", **lived),
        _build_asset(component_type, "built", **lived, **{extendable: True}),
    )

    # Act
    retired = _FRAMEWORK.list_retired_assets(network, 2025)

    # Assert
    assert retired == [ComponentKey("fixed", component_type)]


@pytest.mark.parametrize("component_type", sorted(_CAPACITY_BY_TYPE.keys() - _PASSIVE_BRANCH_TYPES))
def test_each_built_asset_is_carried_as_a_fixed_asset_of_the_capacity_that_the_solve_built(
    component_type: str,
) -> None:
    # Arrange
    capacity = _CAPACITY_BY_TYPE[component_type]
    asset = _build_asset(
        component_type, "battery", lifetime=5.0, **{f"{capacity}_extendable": True}
    )
    key = ComponentKey("battery", component_type)
    solved = _build_solved_network([asset], {key: 12.5})

    # Act
    carried = _FRAMEWORK.build_carried_assets(solved, 2025)

    # Assert
    assert carried == [
        CarriedAsset(
            source=key,
            values={capacity: 12.5, f"{capacity}_extendable": False, "build_year": 2025},
        )
    ]


@pytest.mark.parametrize("component_type", sorted(_PASSIVE_BRANCH_TYPES))
def test_a_built_line_or_transformer_is_not_carried(component_type: str) -> None:
    # Arrange
    branch = _build_asset(component_type, "branch", s_nom_extendable=True, x=0.1)
    solved = _build_solved_network([branch], {ComponentKey("branch", component_type): 30.0})

    # Act
    carried = _FRAMEWORK.build_carried_assets(solved, 2025)

    # Assert
    assert carried == []


def test_an_asset_that_the_solve_did_not_build_or_could_not_build_is_not_carried() -> None:
    # Arrange
    assets = [
        _build_asset("Generator", "unbuilt", p_nom_extendable=True),
        _build_asset("Generator", "fixed", p_nom=10.0),
        _build_asset("Generator", "unsolved", p_nom_extendable=True),
    ]
    solved = _build_solved_network(
        assets,
        {ComponentKey("unbuilt", "Generator"): 0.0, ComponentKey("fixed", "Generator"): 10.0},
    )

    # Act
    carried = _FRAMEWORK.build_carried_assets(solved, 2025)

    # Assert
    assert carried == []


def test_the_capacity_of_each_asset_type_is_the_one_that_its_type_declares() -> None:
    # Arrange
    declared = {
        component_type.name: {parameter.name for parameter in component_type.parameter_types}
        for component_type in _FRAMEWORK.component_types
    }

    # Act
    with_build_years = {
        name for name, attributes in declared.items() if {"build_year", "lifetime"} <= attributes
    }

    # Assert
    assert with_build_years == set(_CAPACITY_BY_TYPE)
    assert all(
        {capacity, f"{capacity}_extendable", f"{capacity}_opt"} <= declared[component_type]
        for component_type, capacity in _CAPACITY_BY_TYPE.items()
    )
