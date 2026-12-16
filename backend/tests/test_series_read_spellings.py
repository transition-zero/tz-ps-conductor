"""A series read where two stored spellings of one component type hold the same series.

A stored document can spell a type in any case, so one staged parquet can hold
``('Load', 'north', 'p_set')`` and ``('load', 'north', 'p_set')``. Both normalise to the
url token ``loads``, so the read must answer one of them and never merge their values.

The read also answers a series the warehouse staged no row for, which is what a timestep
window that empties a series leaves behind.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import DuckdbLimits
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    HeldSeries,
    NetworkKey,
    NetworkRecord,
    ObjectKey,
    SeriesIdentity,
    SeriesIndex,
    TimestepWindow,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_patch import SeriesChangeStaging, SeriesItem
from tz_ps_conductor.series_read import NetworkSeriesRead, read_series_value_differences

_WHEN = datetime(2026, 11, 30, tzinfo=UTC)
_TIMESTEPS = ("2026-01-01T00:00:00", "2026-01-01T01:00:00")
_DECLARED = [("Load", "north", "p_set", 0, 1.0), ("Load", "north", "p_set", 1, 2.0)]
_OTHER_CASE = [("load", "north", "p_set", 0, 7.0), ("load", "north", "p_set", 1, 8.0)]
_GENERATOR = [("Generator", "gas", "p_max_pu", 0, 0.5), ("Generator", "gas", "p_max_pu", 1, 0.25)]

_Row = tuple[str, str, str, int, float]


def _build_read(
    rows: list[_Row], root: Path, staged: list[_Row] | None = None
) -> NetworkSeriesRead:
    """``staged`` names the series the warehouse staged, where that is not the series the
    parquet holds rows for."""
    staging = SeriesChangeStaging(
        staged_parquet=_write_staged_series(rows),
        spellings=ComponentTypeSpellings.build_for_framework(tz_ps_pypsa.FRAMEWORK_NAME),
        limits=DuckdbLimits.build_default(root),
    )
    index = _build_index(rows if staged is None else staged)
    return NetworkSeriesRead(index=index, staging=staging, window=TimestepWindow(0, 2))


def _build_index(rows: list[_Row]) -> SeriesIndex:
    held = {
        SeriesIdentity(component_type, component_name, attribute)
        for component_type, component_name, attribute, _, _ in rows
    }
    return SeriesIndex(_build_record(), tuple(HeldSeries(identity, 2) for identity in sorted(held)))


def _write_staged_series(rows: list[_Row]) -> StoredObject:
    staged = StoredObject(InMemoryObjectStore(), ObjectKey("staging/series.parquet"))
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=staged))
        connection.execute(
            "CREATE TABLE staged (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO staged VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY staged TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")
    return staged


def _build_record() -> NetworkRecord:
    return NetworkRecord(
        key=NetworkKey(project="acme", name="baseline"),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=_WHEN,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("1"), version_number=1, title="v1", created_at=_WHEN
        ),
        timesteps=_TIMESTEPS,
    )


def _read_series(read: NetworkSeriesRead) -> dict[str, Any]:
    body: dict[str, Any] = json.loads(b"".join(read.iterate_json()))
    series: dict[str, Any] = body["series"]
    return series


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        (_DECLARED + _OTHER_CASE, [1.0, 2.0]),
        (_OTHER_CASE + _DECLARED, [1.0, 2.0]),
        (_OTHER_CASE, [7.0, 8.0]),
    ],
    ids=["declared first", "other case first", "no declared spelling stored"],
)
def test_two_stored_spellings_of_one_type_answer_one_series(
    stored: list[_Row], expected: list[float], tmp_path: Path
) -> None:
    # Arrange
    read = _build_read(stored, tmp_path)

    # Act
    answered = _read_series(read)

    # Assert: one spelling's values, never the two merged.
    assert answered == {"loads": {"p_set": {"north": expected}}}


def test_a_comparison_uses_each_versions_selected_type_spelling(tmp_path: Path) -> None:
    before = _build_read(_OTHER_CASE, tmp_path)
    after = _build_read(_OTHER_CASE + _DECLARED, tmp_path)
    (difference,) = read_series_value_differences(before, after)
    assert difference.changed_count == 2
    assert difference.mean_difference == -6


def test_one_stored_spelling_of_each_type_answers_each_series(tmp_path: Path) -> None:
    # Arrange
    read = _build_read([*_DECLARED, *_GENERATOR], tmp_path)

    # Act
    answered = _read_series(read)

    # Assert
    assert answered == {
        "generators": {"p_max_pu": {"gas": [0.5, 0.25]}},
        "loads": {"p_set": {"north": [1.0, 2.0]}},
    }


def test_a_staged_series_with_no_row_answers_an_empty_list(tmp_path: Path) -> None:
    # Arrange: the parquet holds the generator's rows alone, and the load was staged with
    # none, as a timestep window past the load's values leaves it.
    read = _build_read(_GENERATOR, tmp_path, staged=[*_GENERATOR, *_DECLARED])

    # Act
    answered = _read_series(read)

    # Assert
    assert answered == {
        "generators": {"p_max_pu": {"gas": [0.5, 0.25]}},
        "loads": {"p_set": {"north": []}},
    }


def test_a_series_whose_component_type_is_blank_is_left_out(tmp_path: Path) -> None:
    """A stored parameter naming no component type reads as one, and the lookup refuses a
    blank name rather than answering None, so it is never asked."""
    # Arrange
    blank = [("", "north", "p_set", 0, 1.0), ("", "north", "p_set", 1, 2.0)]
    read = _build_read([*blank, *_GENERATOR], tmp_path)

    # Act
    answered = _read_series(read)

    # Assert
    assert answered == {"generators": {"p_max_pu": {"gas": [0.5, 0.25]}}}


def test_a_row_no_staged_series_names_is_left_out(tmp_path: Path) -> None:
    # Arrange
    read = _build_read([*_DECLARED, *_GENERATOR], tmp_path, staged=_DECLARED)

    # Act
    answered = _read_series(read)

    # Assert
    assert answered == {"loads": {"p_set": {"north": [1.0, 2.0]}}}


def test_the_declared_spelling_wins_even_when_the_window_empties_it(tmp_path: Path) -> None:
    # Arrange: both spellings were staged, and the window left rows for the other one only.
    read = _build_read(_OTHER_CASE, tmp_path, staged=[*_DECLARED, *_OTHER_CASE])

    # Act
    answered = _read_series(read)

    # Assert: the losing spelling's values never stand in for the winner's.
    assert answered == {"loads": {"p_set": {"north": []}}}


def test_a_summary_page_takes_one_spelling_and_leaves_out_an_undeclared_type(
    tmp_path: Path,
) -> None:
    # Arrange
    undeclared = [("Gizmo", "x", "p", 0, 1.0), ("Gizmo", "x", "p", 1, 1.0)]
    read = _build_read(_OTHER_CASE + _DECLARED + _GENERATOR + undeclared, tmp_path)

    # Act
    page = read.read_summary_page(limit=1, offset=1)

    # Assert
    assert page.total == 2
    [summarised] = page.series
    assert (summarised.url_token, summarised.component_name) == ("loads", "north")
    assert summarised.summary.total == 3.0


def test_a_summary_answers_none_for_a_mean_and_total_that_overflow(tmp_path: Path) -> None:
    # Arrange
    huge = [("Load", "north", "p_set", 0, 1e308), ("Load", "north", "p_set", 1, 1e308)]
    read = _build_read(huge, tmp_path)

    # Act
    [summarised] = read.read_summary_page(limit=10, offset=0).series

    # Assert
    assert summarised.summary.non_finite_count == 0
    assert (summarised.summary.mean, summarised.summary.total) == (None, None)


def test_a_summary_page_past_the_last_series_still_counts_them(tmp_path: Path) -> None:
    # Arrange
    read = _build_read(_DECLARED + _GENERATOR, tmp_path)

    # Act
    page = read.read_summary_page(limit=10, offset=5)

    # Assert
    assert (page.total, page.series) == (2, ())


def test_a_series_each_version_spells_another_way_is_compared_as_one_series(
    tmp_path: Path,
) -> None:
    # Arrange
    before = _build_read(_DECLARED, tmp_path)
    after = _build_read(
        [("load", "north", "p_set", 0, 1.0), ("load", "north", "p_set", 1, 3.0)], tmp_path
    )

    # Act
    differences = read_series_value_differences(before, after)

    # Assert
    assert [(found.item, found.changed_count) for found in differences] == [
        (SeriesItem("loads", "p_set", "north"), 1)
    ]


def test_a_version_that_stores_two_spellings_compares_the_spelling_a_read_answers(
    tmp_path: Path,
) -> None:
    # Arrange
    before = _build_read(_DECLARED + _OTHER_CASE, tmp_path)
    after = _build_read(
        [*_DECLARED, ("load", "north", "p_set", 0, 9.0), ("load", "north", "p_set", 1, 9.0)],
        tmp_path,
    )

    # Act
    differences = read_series_value_differences(before, after)

    # Assert: the declared spelling holds the same values in both, as a read answers it.
    assert differences == ()
