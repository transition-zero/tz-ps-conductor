"""A network's input series as JSON in the ``SeriesPatch`` shape, built by DuckDB from the
parquet the warehouse staged, so no number becomes a Python float on the way out."""

from __future__ import annotations

import json
from collections.abc import Collection, Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_models import (
    WHOLE_AXIS,
    NetworkRecord,
    SeriesIndex,
    SeriesSelection,
    TimestepWindow,
    VersionId,
)

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_patch import SeriesChangeStaging, _apply_limits

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

_STAGED_SERIES_TABLE = "staged_series_table"

_JSON_OF_VALUE = """CASE
    WHEN isnan(series.value) THEN '"NaN"'
    WHEN series.value = CAST('inf' AS DOUBLE) THEN '"Infinity"'
    WHEN series.value = CAST('-inf' AS DOUBLE) THEN '"-Infinity"'
    ELSE CAST(series.value AS VARCHAR)
END"""
"""DuckDB writes a DOUBLE as the shortest text that reads back as the same number, so the
JSON round-trips; a non-finite one becomes its ``ExtendedFloat`` sentinel."""

_StagedRow = tuple[str, str, str, str]
"""The url token, the stored component type, the component name and the attribute of one
series the body answers."""


def build_selection(
    spellings: ComponentTypeSpellings,
    url_tokens: Collection[str],
    attributes: Collection[str],
    component_names: Collection[str],
    *,
    includes_results: bool = False,
    window: TimestepWindow = WHOLE_AXIS,
) -> SeriesSelection | None:
    """None where the read narrows nothing: no series named and the whole time axis.

    Raises UnknownComponentTypeError for a url token the framework does not declare.
    """
    if window.is_whole_axis and not (
        url_tokens or attributes or component_names or includes_results
    ):
        return None
    return SeriesSelection(
        component_types=frozenset(
            spellings.get_component_type_by_url_token(token).name for token in url_tokens
        ),
        attributes=frozenset(attributes),
        component_names=frozenset(component_names),
        includes_results=includes_results,
        start=window.start,
        stop=window.stop,
    )


@dataclass(frozen=True)
class NetworkSeriesRead:
    """Each read discards the staged parquet when it ends; a caller that reads nothing
    calls ``discard``.

    ``index`` names every series the warehouse staged, whether or not the window left it a
    row, so the body keeps a key for a series the window empties.
    """

    index: SeriesIndex
    staging: SeriesChangeStaging
    window: TimestepWindow

    @property
    def record(self) -> NetworkRecord:
        return self.index.record

    @property
    def version_id(self) -> VersionId:
        return self.record.version.version_id

    @property
    def timesteps(self) -> tuple[str, ...]:
        return self.record.timesteps[self.window.start : self.window.stop]

    @property
    def has_series(self) -> bool:
        """Whether the warehouse staged a series, whatever the window left of it."""
        return bool(self.index.series)

    def iterate_json(self) -> Iterator[bytes]:
        """The whole body, one series to a chunk. The query runs before the first chunk is
        yielded, so taking that chunk is what surfaces a failing query."""
        import duckdb

        try:
            with duckdb.connect() as connection:
                found = _query_series(connection, self)
                yield (
                    b'{"version_id": '
                    + _encode(str(self.version_id))
                    + b', "timesteps": '
                    + json.dumps(list(self.timesteps)).encode("utf-8")
                    + b', "series": {'
                )
                yield from _iterate_series_json(found)
            yield b"}}"
        finally:
            self.discard()

    def read_finite_single_values(self) -> dict[str, dict[str, dict[str, float]]]:
        """The one value of each series, keyed url token, attribute, component name, with
        any that is not a finite number left out. The values become Python floats, so
        stage only series of one value."""
        body = json.loads(b"".join(self.iterate_json()))
        return {
            token: {
                attribute: {
                    component: values[0]
                    for component, values in by_component.items()
                    if len(values) == 1 and not isinstance(values[0], str)
                }
                for attribute, by_component in by_attribute.items()
            }
            for token, by_attribute in body["series"].items()
        }

    def iterate_item_json(self) -> Iterator[bytes]:
        """The body of a read of one series: its values beside the timesteps, never keyed.
        A read that staged no series answers its values as ``[]``."""
        import duckdb

        try:
            with duckdb.connect() as connection:
                values = _read_first_values_json(connection, self)
            yield (
                b'{"version_id": '
                + _encode(str(self.version_id))
                + b', "timesteps": '
                + json.dumps(list(self.timesteps)).encode("utf-8")
                + b', "values": '
                + values.encode("utf-8")
                + b"}"
            )
        finally:
            self.discard()

    def discard(self) -> None:
        self.staging.discard()


def _query_series(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> DuckDBPyConnection:
    _open_staged_series(connection, read)
    _create_staged_series_table(connection, _build_staged_rows(read.index, read.staging.spellings))
    return connection.execute(_build_series_query())


def _open_staged_series(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> None:
    from tz_ps_duckdb_filesystem import StoredObjectFileSystem

    _apply_limits(connection, read.staging.limits)
    connection.register_filesystem(StoredObjectFileSystem(series=read.staging.staged_parquet))


def _read_first_values_json(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> str:
    row = _query_series(connection, read).fetchone()
    return "[]" if row is None else str(row[3])


def _iterate_series_json(found: DuckDBPyConnection) -> Iterator[bytes]:
    token: str | None = None
    attribute: str | None = None
    while row := found.fetchone():
        url_token, held_attribute, component_name, values = row
        yield _build_opening(token, attribute, url_token, held_attribute) + (
            _encode(component_name) + b": " + str(values).encode("utf-8")
        )
        token, attribute = url_token, held_attribute
    if token is not None:
        yield b"}}"


def _build_opening(
    token: str | None, attribute: str | None, url_token: str, held_attribute: str
) -> bytes:
    """What goes before one series: the url token and the attribute it opens, or the comma
    after the series before it under the same pair."""
    if token != url_token:
        closing = b"" if token is None else b"}}, "
        return closing + _encode(url_token) + b": {" + _encode(held_attribute) + b": {"
    if attribute != held_attribute:
        return b"}, " + _encode(held_attribute) + b": {"
    return b", "


def _encode(text: str) -> bytes:
    return json.dumps(text).encode("utf-8")


def _build_staged_rows(index: SeriesIndex, spellings: ComponentTypeSpellings) -> list[_StagedRow]:
    """One row for each series the body answers, keyed by the url token of its declared
    component type. A component type the framework does not declare has no url token to be
    keyed by, so its series is left out.

    Where two stored spellings of one type hold one series, the declared spelling wins,
    then the first in code-point order, so their values are never merged.
    """
    best: dict[tuple[str, str, str], tuple[bool, str]] = {}
    for held in index.series:
        identity = held.identity
        if not identity.component_type.strip():
            continue
        declared = spellings.find_declared_type(identity.component_type)
        if declared is None:
            continue
        keyed = (declared.url_token, identity.attribute, identity.component_name)
        candidate = (identity.component_type != declared.name, identity.component_type)
        if keyed not in best or candidate < best[keyed]:
            best[keyed] = candidate
    return sorted(
        (url_token, component_type, component_name, attribute)
        for (url_token, attribute, component_name), (_, component_type) in best.items()
    )


_STAGED_COLUMNS = ("url_token", "component_type", "component_name", "attribute")


def _create_staged_series_table(connection: DuckDBPyConnection, rows: list[_StagedRow]) -> None:
    """One statement: ``executemany`` inserts a row at a time, and a wide network stages
    thousands of series, which cost more to insert that way than the read they serve."""
    columns = ", ".join(f"{name} VARCHAR" for name in _STAGED_COLUMNS)
    connection.execute(f"CREATE TABLE {_STAGED_SERIES_TABLE} ({columns})")
    if rows:
        unnested = ", ".join("unnest(?::VARCHAR[])" for _ in _STAGED_COLUMNS)
        connection.execute(
            f"INSERT INTO {_STAGED_SERIES_TABLE} SELECT {unnested}",
            [list(column) for column in zip(*rows, strict=True)],
        )


def _build_series_query() -> str:
    """One row per staged series, its values already JSON text. The staged series lead the
    join, so a series the window left no row for answers ``[]`` rather than leaving the
    body."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    SELECT held.url_token, held.attribute, held.component_name,
           '[' || coalesce(
               string_agg({_JSON_OF_VALUE}, ', ' ORDER BY series.timestep_index),
               ''
           ) || ']'
    FROM {_STAGED_SERIES_TABLE} AS held
    LEFT JOIN read_parquet('{SERIES_URL}') AS series
        ON series.component_type = held.component_type
       AND series.component_name = held.component_name
       AND series.attribute = held.attribute
    GROUP BY held.url_token, held.attribute, held.component_name
    ORDER BY held.url_token, held.attribute, held.component_name
    """
