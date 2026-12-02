"""A network's input series as JSON in the ``SeriesPatch`` shape, built by DuckDB from the
parquet the warehouse staged, so no number becomes a Python float on the way out."""

from __future__ import annotations

import json
import math
from collections.abc import Collection, Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_models import (
    ExtendedFloat,
    NetworkRecord,
    SeriesIdentity,
    SeriesSelection,
    SeriesSummary,
    VersionId,
)

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_patch import SeriesChangeStaging, _apply_limits

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

_TYPE_LOOKUP_TABLE = "type_lookup_table"

_JSON_OF_VALUE = """CASE
    WHEN isnan(series.value) THEN '"NaN"'
    WHEN series.value = CAST('inf' AS DOUBLE) THEN '"Infinity"'
    WHEN series.value = CAST('-inf' AS DOUBLE) THEN '"-Infinity"'
    ELSE CAST(series.value AS VARCHAR)
END"""
"""DuckDB writes a DOUBLE as the shortest text that reads back as the same number, so the
JSON round-trips; a non-finite one becomes its ``ExtendedFloat`` sentinel."""


def build_selection(
    spellings: ComponentTypeSpellings,
    url_tokens: Collection[str],
    attributes: Collection[str],
    component_names: Collection[str],
    *,
    includes_results: bool = False,
) -> SeriesSelection | None:
    """Raises UnknownComponentTypeError for a url token the framework does not declare."""
    if not (url_tokens or attributes or component_names or includes_results):
        return None
    return SeriesSelection(
        component_types=frozenset(
            spellings.get_component_type_by_url_token(token).name for token in url_tokens
        ),
        attributes=frozenset(attributes),
        component_names=frozenset(component_names),
        includes_results=includes_results,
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
    calls ``discard``."""

    record: NetworkRecord
    staging: SeriesChangeStaging
    start: int
    stop: int
    """The window of timestep indexes the read answers, ``stop`` exclusive."""

    @property
    def version_id(self) -> VersionId:
        return self.record.version.version_id

    @property
    def timesteps(self) -> tuple[str, ...]:
        return self.record.timesteps[self.start : self.stop]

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

    def holds_series(self) -> bool:
        import duckdb
        from tz_ps_duckdb_filesystem import SERIES_URL

        with duckdb.connect() as connection:
            _open_staged_series(connection, self)
            found = connection.execute(
                f"SELECT 1 FROM read_parquet('{SERIES_URL}') LIMIT 1"
            ).fetchone()
        return found is not None

    def read_means(self) -> dict[SeriesIdentity, float | None]:
        """The mean of each series over its whole length, whatever the window, and None
        for one whose mean is not a finite number."""
        import duckdb
        from tz_ps_duckdb_filesystem import SERIES_URL

        try:
            with duckdb.connect() as connection:
                _open_staged_series(connection, self)
                rows = connection.execute(
                    f"""
                    SELECT component_type, component_name, attribute, avg(value)
                    FROM read_parquet('{SERIES_URL}')
                    GROUP BY ALL
                    """
                ).fetchall()
        finally:
            self.discard()
        return {
            SeriesIdentity(component_type, name, attribute): (
                mean if mean is not None and math.isfinite(mean) else None
            )
            for component_type, name, attribute, mean in rows
        }

    def read_summary_page(self, limit: int, offset: int) -> SeriesSummaryPage:
        """Each series' statistics over its whole length, whatever the window, sorted by url
        token, attribute and component, and cut to the page. A series two stored spellings
        of its type both hold is summarised once, as ``_build_winner_clause`` picks it, and
        one of a type the framework does not declare is left out. No value becomes a Python
        float but the five each series on the page answers."""
        import duckdb

        try:
            with duckdb.connect() as connection:
                _open_staged_series(connection, self)
                rows = _read_type_lookup_rows(connection, self.staging.spellings)
                _create_type_lookup_table(connection, rows)
                winner = _build_winner_clause(rows)
                found = connection.execute(
                    _build_summary_query(winner) + " LIMIT ? OFFSET ?", [limit, offset]
                ).fetchall()
                total = found[0][-1] if found else _read_summary_count(connection, winner)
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


def _query_series(connection: DuckDBPyConnection, read: NetworkSeriesRead) -> DuckDBPyConnection:
    _open_staged_series(connection, read)
    rows = _read_type_lookup_rows(connection, read.staging.spellings)
    _create_type_lookup_table(connection, rows)
    return connection.execute(
        _build_series_query(_build_winner_clause(rows)), [read.start, read.stop]
    )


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


def _read_type_lookup_rows(
    connection: DuckDBPyConnection, spellings: ComponentTypeSpellings
) -> list[tuple[str, str, bool]]:
    """Each stored spelling of a declared type, as its url token, that spelling and
    whether it is the declared one. Matched in Python so the join normalises a type as
    ``SeriesSelection`` does."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    stored = connection.execute(
        f"SELECT DISTINCT component_type FROM read_parquet('{SERIES_URL}')"
    ).fetchall()
    return [
        (declared.url_token, name, name == declared.name)
        for (name,) in stored
        if name.strip() and (declared := spellings.find_declared_type(name)) is not None
    ]


def _create_type_lookup_table(
    connection: DuckDBPyConnection, rows: list[tuple[str, str, bool]]
) -> None:
    connection.execute(
        f"CREATE TABLE {_TYPE_LOOKUP_TABLE} "
        "(url_token VARCHAR, component_type VARCHAR, is_declared_spelling BOOLEAN)"
    )
    if rows:
        connection.executemany(f"INSERT INTO {_TYPE_LOOKUP_TABLE} VALUES (?, ?, ?)", rows)


def _build_winner_clause(rows: list[tuple[str, str, bool]]) -> str:
    """Where two stored spellings of a type hold one series, the declared spelling wins,
    then the first in code-point order, so their values are never merged. The clause is
    empty where each url token has one stored spelling, because the window sorts every
    staged row."""
    if len({url_token for url_token, _, _ in rows}) == len(rows):
        return ""
    return """
        QUALIFY dense_rank() OVER (
            PARTITION BY lookup.url_token, held.attribute, held.component_name
            ORDER BY lookup.is_declared_spelling DESC, held.component_type
        ) = 1
        """


def _build_series_query(winner_clause: str) -> str:
    """One row per series, its values already JSON text. A series in the window's range
    holding no value there answers ``[]``. A component type the framework does not
    declare has no url token to be keyed by, so it is left out."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    SELECT series.url_token, series.attribute, series.component_name,
           '[' || coalesce(
               string_agg({_JSON_OF_VALUE}, ', ' ORDER BY series.timestep_index)
                   FILTER (WHERE series.timestep_index >= $1 AND series.timestep_index < $2),
               ''
           ) || ']'
    FROM (
        SELECT lookup.url_token, held.*
        FROM read_parquet('{SERIES_URL}') AS held
        JOIN {_TYPE_LOOKUP_TABLE} AS lookup ON lookup.component_type = held.component_type
        {winner_clause}
    ) AS series
    GROUP BY series.url_token, series.attribute, series.component_name
    ORDER BY series.url_token, series.attribute, series.component_name
    """


def _build_summary_query(winner_clause: str) -> str:
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    SELECT series.url_token, series.attribute, series.component_name,
        count(*),
        count(*) FILTER (WHERE NOT isfinite(series.value)),
        min(series.value) FILTER (WHERE isfinite(series.value)),
        max(series.value) FILTER (WHERE isfinite(series.value)),
        avg(series.value) FILTER (WHERE isfinite(series.value)),
        sum(series.value) FILTER (WHERE isfinite(series.value)),
        count(*) OVER ()
    FROM (
        SELECT lookup.url_token, held.*
        FROM read_parquet('{SERIES_URL}') AS held
        JOIN {_TYPE_LOOKUP_TABLE} AS lookup ON lookup.component_type = held.component_type
        {winner_clause}
    ) AS series
    GROUP BY series.url_token, series.attribute, series.component_name
    ORDER BY series.url_token, series.attribute, series.component_name
    """


def _read_summary_count(connection: DuckDBPyConnection, winner_clause: str) -> int:
    """For a page past the last series, which carries no row to read the count from."""
    counted = connection.execute(
        f"SELECT count(*) FROM ({_build_summary_query(winner_clause)})"
    ).fetchone()
    return 0 if counted is None else int(counted[0])


def _as_finite(statistic: float | None) -> float | None:
    """A mean or total of finite values can still overflow to an infinity."""
    return statistic if statistic is not None and math.isfinite(statistic) else None
