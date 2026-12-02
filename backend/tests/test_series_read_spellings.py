"""A series read where two stored spellings of one component type hold the same series.

A stored document can spell a type in any case, so one staged parquet can hold
``('Load', 'north', 'p_set')`` and ``('load', 'north', 'p_set')``. Both normalise to the
url token ``loads``, so the read must answer one of them and never merge their values.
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
from tz_ps_models import NetworkKey, NetworkRecord, ObjectKey, VersionId, VersionInfo
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor import series_read
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_patch import SeriesChangeStaging
from tz_ps_conductor.series_read import NetworkSeriesRead

_WHEN = datetime(2026, 11, 30, tzinfo=UTC)
_TIMESTEPS = ("2026-01-01T00:00:00", "2026-01-01T01:00:00")
_DECLARED = [("Load", "north", "p_set", 0, 1.0), ("Load", "north", "p_set", 1, 2.0)]
_OTHER_CASE = [("load", "north", "p_set", 0, 7.0), ("load", "north", "p_set", 1, 8.0)]
_GENERATOR = [("Generator", "gas", "p_max_pu", 0, 0.5), ("Generator", "gas", "p_max_pu", 1, 0.25)]

_Row = tuple[str, str, str, int, float]


def _build_read(rows: list[_Row], root: Path) -> NetworkSeriesRead:
    staging = SeriesChangeStaging(
        staged_parquet=_write_staged_series(rows),
        spellings=ComponentTypeSpellings.build_for_framework(tz_ps_pypsa.FRAMEWORK_NAME),
        limits=DuckdbLimits.build_default(root),
    )
    return NetworkSeriesRead(record=_build_record(), staging=staging, start=0, stop=2)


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


def _read_the_clause_the_read_applies(read: NetworkSeriesRead, patch: pytest.MonkeyPatch) -> str:
    """The clause the read gives its own query, so a read that stopped leaving the window
    out would fail the tests below."""
    applied: list[str] = []
    build_query = series_read._build_series_query

    def _record(winner_clause: str) -> str:
        applied.append(winner_clause)
        return build_query(winner_clause)

    patch.setattr(series_read, "_build_series_query", _record)
    b"".join(read.iterate_json())
    return applied[0]


def test_one_stored_spelling_of_each_type_needs_no_window_function(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    read = _build_read([*_DECLARED, *_GENERATOR], tmp_path)

    # Act
    applied = _read_the_clause_the_read_applies(read, monkeypatch)

    # Assert
    assert applied == ""


def test_two_stored_spellings_of_one_type_need_the_window_function(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    read = _build_read(_DECLARED + _OTHER_CASE, tmp_path)

    # Act
    applied = _read_the_clause_the_read_applies(read, monkeypatch)

    # Assert
    assert "dense_rank()" in applied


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
