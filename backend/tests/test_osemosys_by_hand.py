"""A network the importer produces can be rebuilt through the composer API.

`tz_ps_osemosys` reads a model at the model layer, which verifies nothing. The
composer's `Network` does verify, so the two can disagree about what a valid
network is - and did: an imported model held component types the framework never
declared, and attaching a series needed a keyword the composer never mentions.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_models.component import ComponentKey
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_osemosys.config import load_config
from tz_ps_osemosys.importer import import_folder

from tz_ps_composer.dependencies import discover_frameworks
from tz_ps_composer.network import Network

CSV = Path(__file__).parents[1] / "libs" / "tz_ps_osemosys" / "tests" / "data" / "csv"
CONFIG = CSV.parent / "config.yaml"


@pytest.fixture
def imported() -> NetworkModel:
    discover_frameworks()
    return import_folder(CSV, load_config(CONFIG), name="two-region").network


def _shape(
    network: NetworkModel,
) -> dict[tuple[str, str], set[tuple[str, tuple[object, ...], str]]]:
    return {
        (component.component_type, component.name): {
            (p.attribute, tuple(p.coordinates), str(p.values)) for p in component.parameters
        }
        for component in network.components
    }


def test_an_imported_network_can_be_rebuilt_through_the_composer(imported: NetworkModel) -> None:
    rebuilt = Network(name="by-hand", framework="osemosys")
    rebuilt.timesteps = imported.timesteps

    for component in imported.components:
        rebuilt.add(component.component_type, component.name, **component.metadata)

    for component in imported.components:
        target = rebuilt.get(component.component_type, component.name)
        assert target is not None
        for parameter in component.parameters:
            rebuilt.set_parameter(target, parameter)

    rebuilt.model.validate_values()
    assert _shape(rebuilt.model) == _shape(imported)


def test_a_set_member_is_a_component_the_composer_accepts(imported: NetworkModel) -> None:
    # A timeslice appears in the data only as a coordinate value, so it is a
    # component the importer creates and nothing else would think to declare.
    network = Network(name="by-hand", framework="osemosys")

    network.add("timeslice", "DAY")

    assert network.get("timeslice", "DAY") is not None


def test_a_series_needs_no_capability_argument_from_the_caller() -> None:
    # A component cannot reach its framework, and OSeMOSYS declares capability
    # from a registry rather than generated classes, so without this the caller
    # has to pass a keyword the composer API never mentions.
    discover_frameworks()
    network = Network(name="by-hand", framework="osemosys")
    network.timesteps = ("2025", "2030")
    network.add("region", "REG1")
    technology = network.add("technology", "PWR_GAS")

    network.set_parameter(
        technology,
        Parameter(
            attribute="CapitalCost",
            coordinates=(("region", "REG1"),),
            values=(10.0, 20.0),
        ),
    )

    held = network.model.parameters_for(ComponentKey(name="PWR_GAS", component_type="technology"))
    assert [p.values for p in held] == [(10.0, 20.0)]


def test_a_series_on_an_attribute_that_cannot_hold_one_is_still_refused() -> None:
    # Resolving capability for the caller must not amount to skipping the check.
    discover_frameworks()
    network = Network(name="by-hand", framework="osemosys")
    network.timesteps = ("2025", "2030")
    network.add("region", "REG1")
    technology = network.add("technology", "PWR_GAS")

    with pytest.raises(ValueError, match="series-capable"):
        network.set_parameter(
            technology,
            Parameter(
                attribute="OperationalLife",
                coordinates=(("region", "REG1"),),
                values=(30.0, 30.0),
            ),
        )


def test_a_parameter_on_a_component_this_network_does_not_hold_is_refused() -> None:
    # The parameter would attach to a detached object, and the caller would see
    # nothing wrong until the network came back without it.
    discover_frameworks()
    network = Network(name="by-hand", framework="osemosys")
    network.timesteps = ("2025",)
    other = Network(name="elsewhere", framework="osemosys")
    stray = other.add("technology", "PWR_GAS")

    with pytest.raises(ValueError, match="PWR_GAS"):
        network.set_parameter(
            stray,
            Parameter(
                attribute="OperationalLife",
                value_kind=ValueKind.CONSTANT,
                values=(30.0,),
                coordinates=(("region", "REG1"),),
            ),
        )
