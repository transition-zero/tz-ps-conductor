"""A series CSV is written a block of rows at a time, so what Python holds does not grow
with the length of the time axis.

Measured as ``contract/test_series_read_memory.py`` measures the JSON read: ``tracemalloc`` counts
what Python's own allocator holds, which is where a file built whole would sit. It does
not see what DuckDB holds; the RSS of the 17-million-value case is measured by hand and
reported on the pull request that built the route.
"""

from __future__ import annotations

import json
import tracemalloc
from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel, ProjectModel

from tests.support.solved_versions import write_solved_version
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.series_csv import ROW_BLOCK

pytestmark = [pytest.mark.slow, pytest.mark.memory]

GENERATORS = 20

SHORT_TIMESTEP_COUNT = 8_760

LONG_TIMESTEP_COUNT = 10 * SHORT_TIMESTEP_COUNT

_GROWTH_ALLOWANCE = 2_000_000
"""What the peak may grow by between the two files, measured at about 0.6 MB.

The longer file's text is about 33 MB more, so holding it whole would fail this. Raise it
only with a new measurement beside it."""

_EIGHTEEN_CHARACTER_VALUE = 1 / 3

_BUS = "zone_1"

_PROJECT = "acme"

_NAMES = tuple(f"gen_{index}" for index in range(GENERATORS))


def _build_network(name: str, timesteps: int) -> NetworkModel:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=tuple(f"t{index}" for index in range(timesteps)),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for component_name in _NAMES:
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": component_name,
            "bus": _BUS,
        }
        network.add_or_replace(ComponentModel(**attributes))
    return network


def _create_network(name: str, timesteps: int) -> None:
    get_warehouse().networks.add(_build_network(name, timesteps), "create network")
    values = [_EIGHTEEN_CHARACTER_VALUE] * timesteps
    body = json.dumps({"generators": {"p_max_pu": dict.fromkeys(_NAMES, values)}})
    Project.get(_PROJECT).write_series(name, [body.encode("utf-8")], title="update series")


def _create_solved_network(name: str, timesteps: int) -> None:
    """Each generator holds an output ``p`` and no input series."""
    get_warehouse().networks.add(_build_network(name, timesteps), "create network")
    write_solved_version(
        NetworkKey(project=_PROJECT, name=name),
        _NAMES,
        [f"t{index}" for index in range(timesteps)],
        _EIGHTEEN_CHARACTER_VALUE,
    )


def _iterate_chunks(name: str) -> Any:
    project = Project.get(_PROJECT)
    return project.read_series_csv(
        name,
        url_token="generators",
        attribute="p_max_pu",
        component_names=_NAMES,
        version_id=project.get_network_record(name).version.version_id,
    ).iterate_csv()


def _iterate_output_chunks(name: str) -> Any:
    project = Project.get(_PROJECT)
    return project.read_output_series_csv(
        name,
        url_token="generators",
        attribute="p",
        component_names=_NAMES,
        version_id=project.get_network_record(name).version.version_id,
    ).iterate_csv()


def _measure_the_chunks(name: str, iterate: Callable[[str], Any] = _iterate_chunks) -> int:
    """The peak after the header, so the first query's own cost is not counted. The lower
    of two reads is kept, so a cost the process pays once counts in at most one."""
    peaks = []
    for _ in range(2):
        chunks = iterate(name)
        next(chunks)
        tracemalloc.start()
        try:
            for _ in chunks:
                pass
            peaks.append(tracemalloc.get_traced_memory()[1])
        finally:
            tracemalloc.stop()
    return min(peaks)


@pytest.fixture
def stored_networks() -> None:
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    _create_network("short", SHORT_TIMESTEP_COUNT)
    _create_network("long", LONG_TIMESTEP_COUNT)


@pytest.fixture
def solved_networks() -> None:
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    _create_solved_network("short", SHORT_TIMESTEP_COUNT)
    _create_solved_network("long", LONG_TIMESTEP_COUNT)


def test_the_peak_does_not_grow_with_the_length_of_the_time_axis(stored_networks: None) -> None:
    # Act
    short = _measure_the_chunks("short")
    long = _measure_the_chunks("long")

    # Assert
    assert long - short < _GROWTH_ALLOWANCE, (
        f"{SHORT_TIMESTEP_COUNT} timesteps peaked at {short} bytes and "
        f"{LONG_TIMESTEP_COUNT} at {long}, a growth of {long - short}"
    )


def test_the_long_file_really_carries_every_value(stored_networks: None) -> None:
    """Guards the test above, which an empty file would also satisfy."""
    # Act
    text = b"".join(_iterate_chunks("long")).decode("utf-8")

    # Assert
    rows = text.split("\r\n")
    assert len(rows) == 1 + LONG_TIMESTEP_COUNT
    assert rows[-1] == ",".join([f"t{LONG_TIMESTEP_COUNT - 1}", *["0.3333333333333333"] * 20])


def test_the_long_file_takes_many_blocks() -> None:
    assert LONG_TIMESTEP_COUNT > 10 * ROW_BLOCK


def test_the_output_file_peak_does_not_grow_with_the_length_of_the_time_axis(
    solved_networks: None,
) -> None:
    # Act
    short = _measure_the_chunks("short", _iterate_output_chunks)
    long = _measure_the_chunks("long", _iterate_output_chunks)

    # Assert
    assert long - short < _GROWTH_ALLOWANCE, (
        f"{SHORT_TIMESTEP_COUNT} timesteps of outputs peaked at {short} bytes and "
        f"{LONG_TIMESTEP_COUNT} at {long}, a growth of {long - short}"
    )


def test_the_long_output_file_really_carries_every_value(solved_networks: None) -> None:
    """Guards the test above, which an empty file would also satisfy."""
    # Act
    text = b"".join(_iterate_output_chunks("long")).decode("utf-8")

    # Assert
    rows = text.split("\r\n")
    assert len(rows) == 1 + LONG_TIMESTEP_COUNT
    assert rows[-1] == ",".join([f"t{LONG_TIMESTEP_COUNT - 1}", *["0.3333333333333333"] * 20])
