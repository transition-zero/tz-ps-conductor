"""A network's input series as JSON in the ``SeriesPatch`` shape, built by DuckDB from the
parquet the warehouse staged, so no number becomes a Python float on the way out."""

from __future__ import annotations

import json
import math
from collections.abc import Collection, Generator, Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_models import (
    WHOLE_AXIS,
    ExtendedFloat,
    NetworkRecord,
    SeriesIndex,
    SeriesSelection,
    SeriesSummary,
    TimestepWindow,
    VersionId,
)

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_patch import (
    SeriesChangeStaging,
    SeriesItem,
    open_limited_connection,
)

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
class SummarisedSeries:
    url_token: str
    attribute: str
    component_name: str
    summary: SeriesSummary


@dataclass(frozen=True)
class SeriesSummaryPage:
    total: int
    series: tuple[SummarisedSeries, ...]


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

    def iterate_json(self) -> Generator[bytes]:
        """The whole body, one series to a chunk. The query runs before the first chunk is
        yielded, so taking that chunk is what surfaces a failing query. A caller that takes
        that chunk and then answers without the body closes this, which ends the connection
        the chunk left open and discards the staging."""
        try:
            with open_limited_connection(self.staging.limits) as connection:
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

    def read_single_values(self) -> dict[str, dict[str, dict[str, ExtendedFloat]]]:
        """The one value of each series, keyed url token, attribute, component name, with
        one that is not a finite number as its ``ExtendedFloat`` spelling. The values
        become Python floats, so stage only series of one value."""
        body = json.loads(b"".join(self.iterate_json()))
        return {
            token: {
                attribute: {
                    component: values[0]
                    for component, values in by_component.items()
                    if len(values) == 1
                }
                for attribute, by_component in by_attribute.items()
            }
            for token, by_attribute in body["series"].items()
        }

    def read_finite_single_values(self) -> dict[str, dict[str, dict[str, float]]]:
        """``read_single_values``, with any that is not a finite number left out."""
        return {
            token: {
                attribute: {
                    component: value
                    for component, value in by_component.items()
                    if not isinstance(value, str)
                }
                for attribute, by_component in by_attribute.items()
            }
            for token, by_attribute in self.read_single_values().items()
        }

    def iterate_item_json(self) -> Generator[bytes]:
        """The body of a read of one series: its values beside the timesteps, never keyed.
        A read that staged no series answers its values as ``[]``."""
        try:
            with open_limited_connection(self.staging.limits) as connection:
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

    def read_summary_page(self, limit: int, offset: int) -> SeriesSummaryPage:
        """Each series' statistics over the timesteps the read staged, which its window
        narrows, sorted by url token, attribute and component, and cut to the page. A series
        two stored spellings of its type both hold is summarised once, as
        ``_build_staged_rows`` picks it, and one of a type the framework does not declare is
        left out. No value becomes a Python
        float but the five each series on the page answers."""
        try:
            with open_limited_connection(self.staging.limits) as connection:
                _open_staged_series(connection, self)
                _create_staged_series_table(
                    connection, _build_staged_rows(self.index, self.staging.spellings)
                )
                found = connection.execute(
                    _build_summary_query() + " LIMIT ? OFFSET ?", [limit, offset]
                ).fetchall()
                total = found[0][-1] if found else _read_summary_count(connection)
        finally:
            self.discard()
        return SeriesSummaryPage(
            total=total,
            series=tuple(
                SummarisedSeries(
                    url_token,
                    attribute,
                    component_name,
                    SeriesSummary(
                        length,
                        non_finite_count,
                        minimum,
                        maximum,
                        _as_finite(mean),
                        _as_finite(total_of_values),
                    ),
                )
                for (
                    url_token,
                    attribute,
                    component_name,
                    length,
                    non_finite_count,
                    minimum,
                    maximum,
                    mean,
                    total_of_values,
                    _,
                ) in found
            ),
        )

    def discard(self) -> None:
        self.staging.discard()


@dataclass(frozen=True)
class SeriesValueDifference:
    """One series two versions both hold, with a value that differs at one timestep or
    more. Each index counts from the start of the window the two reads share."""

    item: SeriesItem
    changed_count: int
    first_changed_index: int
    last_changed_index: int
    max_absolute_difference: float | None
    """The largest absolute difference over timesteps with two finite values, or None
    when no timestep holds two."""

    mean_difference: float | None
    """The mean of the second version's value less the first's over timesteps with two
    finite values, or None when no timestep holds two."""


_AFTER_OBJECT = "series_after"
_BEFORE_TABLE = "staged_before"
_AFTER_TABLE = "staged_after"


def read_series_value_differences(
    before: NetworkSeriesRead, after: NetworkSeriesRead
) -> tuple[SeriesValueDifference, ...]:
    """Each series both reads staged whose values differ, sorted by url token, attribute
    and component, matched by url token and timestep index. Each version's series is the
    spelling of its type that a read of that version answers, so a change of spelling
    alone is no difference, and no series is compared twice. Two NaN are the same value.
    DuckDB compares the values where they are staged, so only the numbers of a series
    that differs become Python floats. Both reads are discarded."""
    from tz_ps_duckdb_filesystem import StoredObjectFileSystem

    try:
        if not before.has_series or not after.has_series:
            return ()
        with open_limited_connection(after.staging.limits) as connection:
            connection.register_filesystem(
                StoredObjectFileSystem(
                    series=before.staging.staged_parquet,
                    named={_AFTER_OBJECT: after.staging.staged_parquet},
                )
            )
            for table, read in ((_BEFORE_TABLE, before), (_AFTER_TABLE, after)):
                _create_staged_series_table(
                    connection, _build_staged_rows(read.index, read.staging.spellings), table
                )
            found = connection.execute(_build_difference_query()).fetchall()
    finally:
        before.discard()
        after.discard()
    differences = []
    for url_token, component_name, attribute, *numbers in found:
        changed_count, first, last, maximum, mean = numbers
        differences.append(
            SeriesValueDifference(
                SeriesItem(url_token, attribute, component_name),
                changed_count,
                first,
                last,
                _as_finite(maximum),
                _as_finite(mean),
            )
        )
    return tuple(
        sorted(
            differences,
            key=lambda difference: (
                difference.item.url_token,
                difference.item.attribute,
                difference.item.component_name,
            ),
        )
    )


def _build_difference_query() -> str:
    from tz_ps_duckdb_filesystem import SERIES_URL, build_url

    differs = "before.value IS DISTINCT FROM after.value"
    both_finite = "isfinite(before.value) AND isfinite(after.value)"
    return f"""
    SELECT held_before.url_token, held_before.component_name, held_before.attribute,
        count(*) FILTER (WHERE {differs}),
        min(before.timestep_index) FILTER (WHERE {differs}),
        max(before.timestep_index) FILTER (WHERE {differs}),
        max(abs(after.value - before.value)) FILTER (WHERE {both_finite}),
        avg(after.value - before.value) FILTER (WHERE {both_finite})
    FROM read_parquet('{SERIES_URL}') AS before
    JOIN {_BEFORE_TABLE} AS held_before
        ON held_before.component_type = before.component_type
       AND held_before.component_name = before.component_name
       AND held_before.attribute = before.attribute
    JOIN {_AFTER_TABLE} AS held_after
        ON held_after.url_token = held_before.url_token
       AND held_after.component_name = held_before.component_name
       AND held_after.attribute = held_before.attribute
    JOIN read_parquet('{build_url(_AFTER_OBJECT)}') AS after
        ON after.component_type = held_after.component_type
       AND after.component_name = held_after.component_name
       AND after.attribute = held_after.attribute
       AND after.timestep_index = before.timestep_index
    GROUP BY held_before.url_token, held_before.component_name, held_before.attribute
    HAVING count(*) FILTER (WHERE {differs}) > 0
    """


def _query_series(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> DuckDBPyConnection:
    _open_staged_series(connection, read)
    _create_staged_series_table(connection, _build_staged_rows(read.index, read.staging.spellings))
    return connection.execute(_build_series_query())


def _open_staged_series(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> None:
    from tz_ps_duckdb_filesystem import StoredObjectFileSystem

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


def _create_staged_series_table(
    connection: DuckDBPyConnection, rows: list[_StagedRow], table: str = _STAGED_SERIES_TABLE
) -> None:
    """One statement: ``executemany`` inserts a row at a time, and a wide network stages
    thousands of series, which cost more to insert that way than the read they serve."""
    columns = ", ".join(f"{name} VARCHAR" for name in _STAGED_COLUMNS)
    connection.execute(f"CREATE TABLE {table} ({columns})")
    if rows:
        unnested = ", ".join("unnest(?::VARCHAR[])" for _ in _STAGED_COLUMNS)
        connection.execute(
            f"INSERT INTO {table} SELECT {unnested}",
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


def _build_summary_query() -> str:
    """One row per staged series that holds a value, over the values the staged parquet
    holds. A series the parquet holds no row for is left out, so a count is a length."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    SELECT held.url_token, held.attribute, held.component_name,
        count(*),
        count(*) FILTER (WHERE NOT isfinite(series.value)),
        min(series.value) FILTER (WHERE isfinite(series.value)),
        max(series.value) FILTER (WHERE isfinite(series.value)),
        avg(series.value) FILTER (WHERE isfinite(series.value)),
        sum(series.value) FILTER (WHERE isfinite(series.value)),
        count(*) OVER ()
    FROM {_STAGED_SERIES_TABLE} AS held
    JOIN read_parquet('{SERIES_URL}') AS series
        ON series.component_type = held.component_type
       AND series.component_name = held.component_name
       AND series.attribute = held.attribute
    GROUP BY held.url_token, held.attribute, held.component_name
    ORDER BY held.url_token, held.attribute, held.component_name
    """


def _read_summary_count(connection: DuckDBPyConnection) -> int:
    """For a page past the last series, which carries no row to read the count from."""
    counted = connection.execute(f"SELECT count(*) FROM ({_build_summary_query()})").fetchone()
    return 0 if counted is None else int(counted[0])


def _as_finite(statistic: float | None) -> float | None:
    """A mean or total of finite values can still overflow to an infinity."""
    return statistic if statistic is not None and math.isfinite(statistic) else None
