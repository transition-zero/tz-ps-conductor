"""A year of hourly values is written without becoming Python objects.

``tracemalloc`` counts allocations through Python's own allocator and not the buffer of a
NumPy array, so it measures exactly the thing this path avoids: one Python object for
each number.

The figure is not a small absolute number, because DuckDB's JSON reader takes a fixed
read buffer of about 33 MB through the fsspec bridge whatever the body holds. That cost
does not move with the network, so what this file asserts is the shape of the curve: the
peak must not grow with the count of numbers. An absolute bound would either pass a path
that read every number into Python, or fail on the buffer alone.
"""

from __future__ import annotations

import json
import tracemalloc
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, NetworkStatus, ProjectModel
from tz_ps_ports import ObjectStore

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import build_object_store, get_warehouse
from tz_ps_conductor.series_patch_lines import iterate_item_lines, iterate_series_lines

pytestmark = [pytest.mark.slow, pytest.mark.memory]

TIMESTEP_COUNT = 8_760
"""One year of hourly values, which is the size #208 §11 names."""

FEW_GENERATORS = 2

MANY_GENERATORS = 100
"""Fifty times the smaller body, so a per-number cost cannot hide inside the noise."""

_GROWTH_ALLOWANCE = 2_000_000
"""What the peak may grow by between the two bodies, measured at under 0.1 MB.

One Python float for each of the numbers the larger body adds costs about 28 MB, so this
allowance is more than an order of magnitude below the failure it exists to catch. Raise
it only with a new measurement beside it.
"""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_DUCKDB_DEFAULT_MAXIMUM_OBJECT_SIZE = 16_777_216
"""The largest JSON object DuckDB reads when the reader is not told the size."""

_EIGHTEEN_CHARACTER_VALUE = 1 / 3
"""Written as 0.3333333333333333, so the larger body passes 16 MiB."""

_BUS = "zone_1"

_PROJECT = "acme"

_CHUNK_BYTES = 64 * 1024


def _build_key(name: str) -> NetworkKey:
    return NetworkKey(project=_PROJECT, name=name)


def _list_timesteps() -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(TIMESTEP_COUNT))


def _build_network(name: str, generators: int) -> NetworkModel:
    """The components alone. The numbers arrive through the change."""
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=_list_timesteps(),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for index in range(generators):
        network.add_or_replace(_build_generator(index))
    return network


def _build_generator(index: int) -> ComponentModel:
    # Splatted rather than passed as keywords: ComponentModel carries its attributes as
    # extras, which a keyword call cannot express to the type checker.
    attributes: dict[str, Any] = {
        "component_type": "Generator",
        "name": f"gen_{index}",
        "bus": _BUS,
    }
    return ComponentModel(**attributes)


def _write_body_file(path: Path, generators: int, value: float = 0.5) -> Path:
    """The request body as a file, built before any measurement starts.

    This makes a Python float for each number and the measured call never does, which is
    the point: tracemalloc counts only what is allocated while it traces.
    """
    series = {f"gen_{index}": [value] * TIMESTEP_COUNT for index in range(generators)}
    path.write_text(json.dumps({"generators": {"p_max_pu": series}}), encoding="utf-8")
    return path


def _iterate_chunks(path: Path) -> Iterator[bytes]:
    """One chunk at a time, so the measured call never holds the whole body."""
    with path.open("rb") as stream:
        while chunk := stream.read(_CHUNK_BYTES):
            yield chunk


def _change_the_series(name: str, body: Path) -> None:
    Project.get(_PROJECT).write_series(name, _iterate_chunks(body), title="update series")


def _measure_the_change(name: str, body: Path) -> int:
    tracemalloc.start()
    try:
        _change_the_series(name, body)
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


@pytest.fixture
def warmed(tmp_path: Path, stored_networks: None) -> None:
    """One change before any measured one. The first write through this path imports
    DuckDB's and fsspec's Python layers, about 30 MB that has nothing to do with the
    numbers, and a server pays it once per process rather than once per request."""
    _change_the_series("small", _write_body_file(tmp_path / "warm.json", FEW_GENERATORS))


def test_the_peak_does_not_grow_with_the_count_of_numbers(tmp_path: Path, warmed: None) -> None:
    small = _measure_the_change("small", _write_body_file(tmp_path / "s.json", FEW_GENERATORS))
    large = _measure_the_change("large", _write_body_file(tmp_path / "l.json", MANY_GENERATORS))

    assert large - small < _GROWTH_ALLOWANCE, (
        f"{FEW_GENERATORS} generators peaked at {small} bytes and {MANY_GENERATORS} at "
        f"{large}, a growth of {large - small} over "
        f"{(MANY_GENERATORS - FEW_GENERATORS) * TIMESTEP_COUNT} further numbers"
    )


def test_the_allowance_is_below_one_python_object_per_added_number() -> None:
    """Guards the allowance above: raised past this figure the test would pass with a
    path that read every number of the larger body into Python."""
    added = (MANY_GENERATORS - FEW_GENERATORS) * TIMESTEP_COUNT
    assert added * _BYTES_PER_PYTHON_FLOAT > _GROWTH_ALLOWANCE


def test_the_body_really_carries_a_year_of_values(tmp_path: Path, stored_networks: None) -> None:
    """Guards the test above, which an empty body would also satisfy."""
    _change_the_series("large", _write_body_file(tmp_path / "l.json", MANY_GENERATORS))

    held = get_warehouse().networks.get_version(_build_key("large")).network
    assert _calculate_written_value_count(held) == MANY_GENERATORS * TIMESTEP_COUNT
    assert held.status is NetworkStatus.NOT_RUN


def test_a_body_above_duckdbs_default_object_size_is_written(
    tmp_path: Path, stored_networks: None
) -> None:
    body = _write_body_file(tmp_path / "l.json", MANY_GENERATORS, _EIGHTEEN_CHARACTER_VALUE)
    assert body.stat().st_size > _DUCKDB_DEFAULT_MAXIMUM_OBJECT_SIZE

    _change_the_series("large", body)

    held = get_warehouse().networks.get_version(_build_key("large")).network
    assert _calculate_written_value_count(held) == MANY_GENERATORS * TIMESTEP_COUNT


def _calculate_written_value_count(network: NetworkModel) -> int:
    return sum(
        len(parameter.values)
        for component in network.components
        for parameter in component.parameters
    )


LONG_SERIES_VALUES = 1_000_000
"""About 20 MB of value text in one series, so a copy of it stands out from the noise."""

_COPIES_OF_THE_SERIES = 3
"""The buffer the body is read into and the one copy staged from it, with room to spare.
Joining the series into its line, or slicing it again, would pass three copies."""


@pytest.mark.parametrize("is_an_item", [False, True], ids=["patch", "item"])
def test_one_long_series_is_held_twice_at_most_while_it_is_staged(
    tmp_path: Path, is_an_item: bool
) -> None:
    """The warehouse's own write is left out: it holds the network's timesteps, which
    grow with the series."""
    # Arrange
    values = [_EIGHTEEN_CHARACTER_VALUE] * LONG_SERIES_VALUES
    text_bytes = len(json.dumps(values))
    body = tmp_path / "long.json"
    content = {"values": values} if is_an_item else {"generators": {"p_max_pu": {"gen_0": values}}}
    body.write_text(json.dumps(content), encoding="utf-8")
    del values, content
    key = _build_key("long")
    lines = (
        iterate_item_lines(key, "generators", "p_max_pu", "gen_0", _iterate_chunks(body))
        if is_an_item
        else iterate_series_lines(key, _iterate_chunks(body))
    )

    # Act
    tracemalloc.start()
    try:
        with (tmp_path / "batch.json").open("wb") as stream:
            for line in lines:
                for part in line:
                    stream.write(part)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    # Assert
    assert peak < _COPIES_OF_THE_SERIES * text_bytes, (
        f"a series of {text_bytes} bytes of text peaked at {peak} bytes"
    )
