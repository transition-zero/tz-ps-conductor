"""A year of hourly values is read back as JSON without becoming Python objects.

The mirror of ``test_series_patch_memory.py``, and measured the same way: ``tracemalloc``
counts what Python's own allocator holds, so it sees one object per number and not what
DuckDB holds. The read carries a fixed cost whatever the network, so what this asserts is
the shape of the curve: the peak must not grow with the count of numbers.
"""

from __future__ import annotations

import json
import tracemalloc
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import ComponentModel, NetworkModel, ProjectModel
from tz_ps_ports import ObjectStore

from tz_ps_composer import Project
from tz_ps_composer.dependencies import build_object_store, get_warehouse

pytestmark = pytest.mark.slow

TIMESTEP_COUNT = 8_760
"""One year of hourly values."""

FEW_GENERATORS = 2

MANY_GENERATORS = 100

_GROWTH_ALLOWANCE = 2_000_000
"""What the peak may grow by between the two reads, measured at about 0.45 MB.

Holding a Python float for each number the larger read adds costs about 45 MB. Raise it
only with a new measurement beside it.
"""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_EIGHTEEN_CHARACTER_VALUE = 1 / 3

_BUS = "zone_1"

_PROJECT = "acme"


def _build_network(name: str, generators: int) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for index in range(generators):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": f"gen_{index}",
            "bus": _BUS,
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _write_series(name: str, generators: int) -> None:
    """Before any measurement, so the floats this makes are not counted."""
    values = [_EIGHTEEN_CHARACTER_VALUE] * TIMESTEP_COUNT
    series = {f"gen_{index}": values for index in range(generators)}
    body = json.dumps({"generators": {"p_max_pu": series}}).encode("utf-8")
    Project.get(_PROJECT).write_series(name, [body], title="update series")


def _read_the_series(name: str) -> int:
    """Answers the count of bytes read, and holds none of them past their chunk."""
    read = Project.get(_PROJECT).read_series(name)
    return sum(len(chunk) for chunk in read.iterate_json())


def _measure_the_read(name: str) -> int:
    tracemalloc.start()
    try:
        _read_the_series(name)
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


@pytest.fixture
def object_store(tmp_path: Path) -> ObjectStore:
    return build_object_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def stored_networks() -> None:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    warehouse.networks.add(_build_network("small", FEW_GENERATORS), "create network")
    warehouse.networks.add(_build_network("large", MANY_GENERATORS), "create network")
    _write_series("small", FEW_GENERATORS)
    _write_series("large", MANY_GENERATORS)


@pytest.fixture
def warmed(stored_networks: None) -> None:
    """One read before any measured one, for the import cost a server pays once."""
    _read_the_series("small")


def test_the_peak_does_not_grow_with_the_count_of_numbers(warmed: None) -> None:
    small = _measure_the_read("small")
    large = _measure_the_read("large")

    assert large - small < _GROWTH_ALLOWANCE, (
        f"{FEW_GENERATORS} generators peaked at {small} bytes and {MANY_GENERATORS} at "
        f"{large}, a growth of {large - small} over "
        f"{(MANY_GENERATORS - FEW_GENERATORS) * TIMESTEP_COUNT} further numbers"
    )


def test_the_allowance_is_below_one_python_object_per_added_number() -> None:
    added = (MANY_GENERATORS - FEW_GENERATORS) * TIMESTEP_COUNT
    assert added * _BYTES_PER_PYTHON_FLOAT > _GROWTH_ALLOWANCE


def test_the_read_really_carries_a_year_of_values(stored_networks: None) -> None:
    """Guards the test above, which an empty read would also satisfy."""
    read = Project.get(_PROJECT).read_series("large")
    body = json.loads(b"".join(read.iterate_json()))

    held = body["series"]["generators"]["p_max_pu"]
    assert len(held) == MANY_GENERATORS
    assert all(values == [_EIGHTEEN_CHARACTER_VALUE] * TIMESTEP_COUNT for values in held.values())
