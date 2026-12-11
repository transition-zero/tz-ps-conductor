"""A wide series file is written without its values becoming Python objects, and within a
DuckDB memory limit far below what gathering every column at once would hold.

``tracemalloc`` counts what Python's own allocator holds, which is where a Python float for
each value would sit; it does not see what DuckDB holds. The two files hold as many series
and differ only in the length of the axis, so the series' own Python objects cancel out.
"""

from __future__ import annotations

import tracemalloc
from pathlib import Path
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import ComponentKey, ComponentModel, NetworkKey, NetworkModel, ProjectModel

from tz_ps_conductor import Project, SeriesStagingSpace
from tz_ps_conductor.dependencies import get_object_store, get_warehouse
from tz_ps_conductor.errors import UnreadableSeriesFileError
from tz_ps_conductor.series_csv_file import SeriesCsvFile
from tz_ps_conductor.series_parquet_file import SeriesParquetFile

pytestmark = pytest.mark.slow

SERIES_COUNT = 1_142

SHORT_TIMESTEP_COUNT = 24

LONG_TIMESTEP_COUNT = 8_760
"""With ``SERIES_COUNT``, 10,003,920 values."""

_GROWTH_ALLOWANCE = 2_000_000
"""What the peak may grow by between the two files, measured at about 1.0 MB.

One Python float for each of the values the longer file adds costs about 320 MB, so this
allowance is two orders of magnitude below the failure it exists to catch. Raise it only
with a new measurement beside it."""

STAGING_LIMIT_BYTES = 128 * 1024 * 1024

LIMITED_SERIES_COUNT = 240
"""On the long axis, 2,102,400 values, whose one ordered aggregate needs several times the
staging limit; on the short one, more than twice the columns one aggregate fits in it."""

WIDE_PARQUET_SERIES_COUNT = 5_000
"""More columns than one aggregate fits in under ``STAGING_LIMIT_BYTES``. A Parquet cell is a
DOUBLE, so 2,400 columns still fit whole, and a file of 240 needs no batches."""

_VALUE = "0.25"

_OPEN_QUOTE_CHARACTERS = 64 * 1024 * 1024
"""A malformed line four times the 16 MiB the sniff reads of one record."""

_OPEN_QUOTE_PEAK_BYTES = 48 * 1024 * 1024
"""Above what the sniff holds of one record and below the line it never reads whole."""

_PROJECT = "acme"

_BUS = "zone_1"

_ATTRIBUTE = "p_max_pu"


def _build_names(count: int) -> tuple[str, ...]:
    return tuple(f"gen_{index}" for index in range(count))


def _build_timesteps(count: int) -> tuple[str, ...]:
    return tuple(f"t{index}" for index in range(count))


def _create_network(name: str, series: int, timesteps: int) -> None:
    network = NetworkModel(
        project_name=_PROJECT,
        name=name,
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=_build_timesteps(timesteps),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name=_BUS))
    for component_name in _build_names(series):
        # Splatted: ComponentModel carries its attributes as extras.
        attributes: dict[str, Any] = {
            "component_type": "Generator",
            "name": component_name,
            "bus": _BUS,
        }
        network.add_or_replace(ComponentModel(**attributes))
    get_warehouse().networks.add(network, "create network")


def _write_file(path: Path, series: int, timesteps: int) -> SeriesCsvFile:
    """Written a row at a time, before any measurement starts."""
    names = _build_names(series)
    labels = _build_timesteps(timesteps)
    cells = "," + ",".join([_VALUE] * series)
    with path.open("w", encoding="utf-8", newline="") as stream:
        stream.write(",".join(("timestep", *names)))
        for label in labels:
            stream.write("\r\n" + label + cells)
    return SeriesCsvFile(path, "generators", _ATTRIBUTE, labels, frozenset(names))


def _write_parquet_file(path: Path, series: int, timesteps: int) -> SeriesParquetFile:
    names = _build_names(series)
    columns = ", ".join(f"{_VALUE} AS {name}" for name in names)
    connection = duckdb.connect()
    try:
        connection.execute(
            f"COPY (SELECT 't' || position AS timestep, {columns} FROM range({timesteps}) "
            f"AS rows(position)) TO '{path.as_posix()}' (FORMAT parquet)"
        )
    finally:
        connection.close()
    return SeriesParquetFile(
        path, "generators", _ATTRIBUTE, _build_timesteps(timesteps), frozenset(names)
    )


def _measure_the_write(project: Project, name: str, source: SeriesCsvFile) -> int:
    tracemalloc.start()
    try:
        project.write_series(name, [source], title="from a file")
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


def _read_last_series(name: str, series: int) -> list[float]:
    held = get_warehouse().networks.get_version(NetworkKey(project=_PROJECT, name=name))
    key = ComponentKey(name=f"gen_{series - 1}", component_type="Generator")
    component = held.network.find_component(key)
    assert component is not None
    parameter = component.find_parameter(_ATTRIBUTE)
    assert parameter is not None
    return list(parameter.values)


@pytest.fixture
def stored_networks() -> None:
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    _create_network("warm", SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    _create_network("short", SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    _create_network("long", SERIES_COUNT, LONG_TIMESTEP_COUNT)


@pytest.mark.memory
def test_the_peak_does_not_grow_with_the_count_of_values(
    tmp_path: Path, stored_networks: None
) -> None:
    # Arrange
    project = Project.get(_PROJECT)
    warm = _write_file(tmp_path / "warm.csv", SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    project.write_series("warm", [warm], title="from a file")
    short = _write_file(tmp_path / "short.csv", SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    long = _write_file(tmp_path / "long.csv", SERIES_COUNT, LONG_TIMESTEP_COUNT)

    # Act
    short_peak = _measure_the_write(project, "short", short)
    long_peak = _measure_the_write(project, "long", long)

    # Assert
    assert long_peak - short_peak < _GROWTH_ALLOWANCE, (
        f"{SHORT_TIMESTEP_COUNT} timesteps peaked at {short_peak} bytes and "
        f"{LONG_TIMESTEP_COUNT} at {long_peak}, a growth of {long_peak - short_peak} over "
        f"{SERIES_COUNT * (LONG_TIMESTEP_COUNT - SHORT_TIMESTEP_COUNT)} further values"
    )
    assert _read_last_series("long", SERIES_COUNT) == [0.25] * LONG_TIMESTEP_COUNT


@pytest.fixture
def bounded_project(tmp_path: Path) -> Project:
    warehouse = get_warehouse()
    warehouse.projects.create(ProjectModel(name=_PROJECT))
    _create_network("year", LIMITED_SERIES_COUNT, LONG_TIMESTEP_COUNT)
    _create_network("day", LIMITED_SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    staging_space = SeriesStagingSpace(
        get_object_store(), DuckdbLimits(STAGING_LIMIT_BYTES, tmp_path / "duckdb-temp")
    )
    return Project.build_factory(warehouse, staging_space).get(_PROJECT)


def test_a_file_holding_many_times_the_staging_limit_is_written(
    tmp_path: Path, bounded_project: Project
) -> None:
    # Arrange
    source = _write_file(tmp_path / "year.csv", LIMITED_SERIES_COUNT, LONG_TIMESTEP_COUNT)

    # Act
    written = bounded_project.write_series("year", [source], title="from a file")

    # Assert
    assert len(written.changed) == LIMITED_SERIES_COUNT
    assert _read_last_series("year", LIMITED_SERIES_COUNT) == [0.25] * LONG_TIMESTEP_COUNT


def test_a_file_of_many_short_columns_is_written_within_the_staging_limit(
    tmp_path: Path, bounded_project: Project
) -> None:
    # Arrange
    source = _write_file(tmp_path / "day.csv", LIMITED_SERIES_COUNT, SHORT_TIMESTEP_COUNT)

    # Act
    written = bounded_project.write_series("day", [source], title="from a file")

    # Assert
    assert len(written.changed) == LIMITED_SERIES_COUNT
    assert _read_last_series("day", LIMITED_SERIES_COUNT) == [0.25] * SHORT_TIMESTEP_COUNT


def test_a_parquet_file_of_many_short_columns_is_written_within_the_staging_limit(
    tmp_path: Path, bounded_project: Project
) -> None:
    # Arrange
    _create_network("wide", WIDE_PARQUET_SERIES_COUNT, SHORT_TIMESTEP_COUNT)
    source = _write_parquet_file(
        tmp_path / "wide.parquet", WIDE_PARQUET_SERIES_COUNT, SHORT_TIMESTEP_COUNT
    )

    # Act
    written = bounded_project.write_series("wide", [source], title="from a file")

    # Assert
    assert len(written.changed) == WIDE_PARQUET_SERIES_COUNT
    assert _read_last_series("wide", WIDE_PARQUET_SERIES_COUNT) == [0.25] * SHORT_TIMESTEP_COUNT


@pytest.mark.memory
def test_a_line_with_a_quote_that_is_never_closed_is_not_read_whole(tmp_path: Path) -> None:
    # Arrange
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    _create_network("open", 1, SHORT_TIMESTEP_COUNT)
    path = tmp_path / "open.csv"
    with path.open("w", encoding="utf-8") as stream:
        stream.write('timestep,"gen_0')
        for _ in range(_OPEN_QUOTE_CHARACTERS // (1024 * 1024)):
            stream.write("x" * 1024 * 1024)
    names = _build_names(1)
    source = SeriesCsvFile(
        path, "generators", _ATTRIBUTE, _build_timesteps(SHORT_TIMESTEP_COUNT), frozenset(names)
    )
    project = Project.get(_PROJECT)

    # Act
    tracemalloc.start()
    try:
        with pytest.raises(UnreadableSeriesFileError):
            project.write_series("open", [source], title="from a file")
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    # Assert
    assert peak < _OPEN_QUOTE_PEAK_BYTES, f"the refusal peaked at {peak} bytes"


_OPEN_QUOTE_LINE = b"xxxxxxx\n"

_OPEN_QUOTE_LINES = 2 * 1024 * 1024
"""Short lines under a quote that is never closed, 16 MiB in all, so a string for each
line would hold about twice the peak bound."""


@pytest.mark.memory
def test_many_short_lines_under_a_quote_that_is_never_closed_are_not_held_one_by_one(
    tmp_path: Path,
) -> None:
    # Arrange
    get_warehouse().projects.create(ProjectModel(name=_PROJECT))
    _create_network("open", 1, SHORT_TIMESTEP_COUNT)
    path = tmp_path / "open.csv"
    path.write_bytes(b'timestep,"' + _OPEN_QUOTE_LINE * _OPEN_QUOTE_LINES)
    names = _build_names(1)
    source = SeriesCsvFile(
        path, "generators", _ATTRIBUTE, _build_timesteps(SHORT_TIMESTEP_COUNT), frozenset(names)
    )
    project = Project.get(_PROJECT)

    # Act
    tracemalloc.start()
    try:
        with pytest.raises(UnreadableSeriesFileError):
            project.write_series("open", [source], title="from a file")
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    # Assert
    assert peak < _OPEN_QUOTE_PEAK_BYTES, f"the refusal peaked at {peak} bytes"
