"""A network holding a year of hourly values is saved without a Python object per number.

Measured with ``tracemalloc``, as ``test_series_read_memory.py`` measures a read; it sees
NumPy's buffers as well as Python's objects. The save starts by dumping the model, which
costs a Python float for each number whatever the warehouse does, so what this asserts is
what the save adds on top of that dump.
"""

from __future__ import annotations

import tracemalloc
from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import ComponentKey, ComponentModel, NetworkModel, Parameter, ProjectModel

from tz_ps_composer.dependencies import get_warehouse

pytestmark = pytest.mark.slow

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

GENERATORS = 64

_BYTES_PER_NUMBER = 16
"""What the save's peak may exceed the dump's by, for each number the network holds,
measured at under 0.1.

A row tuple per number, as the save once built, measured at about 196. Raise it only
with a new measurement beside it.
"""

_BYTES_PER_TUPLE_OF_FIVE = 80
"""The tuple a row per number costs on its own, before its integer index."""

_MEASURED_TIMES = 2
"""The lower peak is kept, so a cost the process pays once counts in at most one."""

_BUS = "zone_1"

_PROJECT = "acme"


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name="year",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for index in range(GENERATORS):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": f"gen_{index}",
            "bus": _BUS,
        }
        generator = ComponentModel(**attributes)
        network.add_or_replace(generator)
        values = tuple((step + index) / 7 for step in range(TIMESTEP_COUNT))
        generator.set_parameter(
            Parameter(attribute="p_max_pu", values=values), check_capability=False
        )
    return network


def _measure_the_lower_peak(measure: Callable[[int], object]) -> int:
    peaks = []
    for attempt in range(_MEASURED_TIMES):
        tracemalloc.start()
        try:
            measure(attempt)
            peaks.append(tracemalloc.get_traced_memory()[1])
        finally:
            tracemalloc.stop()
    return min(peaks)


def _get_component(network: NetworkModel, key: ComponentKey) -> ComponentModel:
    component = network.find_component(key)
    assert component is not None
    return component


@pytest.fixture
def project() -> None:
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))


def test_the_save_adds_less_than_a_python_object_per_number_to_the_dump(
    project: None,
) -> None:
    # Arrange
    network = _build_network()
    copies = [network.model_copy(update={"name": f"year-{index}"}) for index in range(2)]

    # Act
    dump = _measure_the_lower_peak(lambda attempt: network.model_dump(mode="json"))
    save = _measure_the_lower_peak(
        lambda attempt: get_warehouse().networks.add(copies[attempt], "create network")
    )

    # Assert
    numbers = GENERATORS * TIMESTEP_COUNT
    assert save - dump < numbers * _BYTES_PER_NUMBER, (
        f"the dump peaked at {dump} bytes and the save at {save}: "
        f"{(save - dump) / numbers:.1f} bytes per number over the dump"
    )


def test_the_allowance_is_below_a_tuple_per_number() -> None:
    assert _BYTES_PER_NUMBER < _BYTES_PER_TUPLE_OF_FIVE


def test_the_save_really_holds_a_year_of_values(project: None) -> None:
    """Guards the bound above, which a save that dropped the series would also meet."""
    # Arrange
    network = _build_network()

    # Act
    get_warehouse().networks.add(network, "create network")

    # Assert
    held = get_warehouse().networks.get_version(network.network_key).network
    key = ComponentKey(name=f"gen_{GENERATORS - 1}", component_type="Generator")
    parameter = _get_component(held, key).find_parameter("p_max_pu")
    assert parameter is not None
    assert list(parameter.values) == [(step + GENERATORS - 1) / 7 for step in range(TIMESTEP_COUNT)]
