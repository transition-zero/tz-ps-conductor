"""A series read where two stored spellings of one component type hold the same series.

A stored document can spell a type in any case, so one staged parquet can hold
``('Load', 'north', 'p_set')`` and ``('load', 'north', 'p_set')``. Both normalise to the
url token ``loads``, so the read must answer one of them and never merge their values.
"""

from __future__ import annotations

import duckdb
import pytest
import tz_ps_pypsa
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import ObjectKey
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_read import (
    _build_series_query,
    _build_winner_clause,
    _create_type_lookup_table,
    _read_type_lookup_rows,
)

_DECLARED = [("Load", "north", "p_set", 0, 1.0), ("Load", "north", "p_set", 1, 2.0)]
_OTHER_CASE = [("load", "north", "p_set", 0, 7.0), ("load", "north", "p_set", 1, 8.0)]


def _build_staged_series(rows: list[tuple[str, str, str, int, float]]) -> StoredObject:
    staged = StoredObject(InMemoryObjectStore(), ObjectKey("staging/series.parquet"))
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=staged))
        connection.execute(
            "CREATE TABLE staged (component_type VARCHAR, component_name VARCHAR, "
            "attribute VARCHAR, timestep_index INTEGER, value DOUBLE)"
        )
        connection.executemany("INSERT INTO staged VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(f"COPY staged TO '{SERIES_URL}' (FORMAT PARQUET)")
    return staged


def _read_series(staged: StoredObject) -> list[tuple[str, str, str, str]]:
    spellings = ComponentTypeSpellings.build_for_framework(tz_ps_pypsa.FRAMEWORK_NAME)
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=staged))
        rows = _read_type_lookup_rows(connection, spellings)
        _create_type_lookup_table(connection, rows)
        query = _build_series_query(_build_winner_clause(rows))
        return connection.execute(query, [0, 2]).fetchall()


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        (_DECLARED + _OTHER_CASE, "[1.0, 2.0]"),
        (_OTHER_CASE + _DECLARED, "[1.0, 2.0]"),
        (_OTHER_CASE, "[7.0, 8.0]"),
    ],
    ids=["declared first", "other case first", "no declared spelling stored"],
)
def test_two_stored_spellings_of_one_type_answer_one_series(
    stored: list[tuple[str, str, str, int, float]], expected: str
) -> None:
    # Arrange
    staged = _build_staged_series(stored)

    # Act
    answered = _read_series(staged)

    # Assert: one row for the url token, holding one spelling's values and not both.
    assert answered == [("loads", "p_set", "north", expected)]


def test_one_stored_spelling_of_each_type_still_answers_each_series() -> None:
    # Arrange
    staged = _build_staged_series(
        [
            *_DECLARED,
            ("Generator", "gas", "p_max_pu", 0, 0.5),
            ("Generator", "gas", "p_max_pu", 1, 0.25),
        ]
    )

    # Act
    answered = _read_series(staged)

    # Assert
    assert answered == [
        ("generators", "p_max_pu", "gas", "[0.5, 0.25]"),
        ("loads", "p_set", "north", "[1.0, 2.0]"),
    ]
