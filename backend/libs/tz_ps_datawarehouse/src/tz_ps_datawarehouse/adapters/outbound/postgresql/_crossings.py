"""The DuckDB side of a handover (design section 8): one DuckDB session that holds a
parquet object and the PostgreSQL database, attached through DuckDB's ``postgres``
extension. DuckDB opens its own connection to PostgreSQL, so what it writes commits in a
transaction of its own: a parquet's series go to the staging table, and the application's
transaction moves them from there."""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from sqlalchemy.engine import URL
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_expression_sql import (
    MEASURES_TABLE,
    SERIES_TABLE,
    AggregatePlan,
    build_aggregate_statement,
    build_empty_measures_select,
    build_empty_series_select,
)
from tz_ps_models import WHOLE_AXIS, SeriesIdentity, TimestepWindow
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._expression_answer import (
    AggregateAnswer,
    build_aggregate_answer,
    read_aggregate_columns,
)
from tz_ps_datawarehouse.adapters.outbound._series_change_validation import (
    validate_storable_series,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    _create_wanted_table,
    _open_connection,
    normalise_timestep_index,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.bundled_extension import load_postgres
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

ATTACHED = "pg"
"""The name the PostgreSQL database takes inside the DuckDB session."""

_LIBPQ_DRIVER = "postgresql"

BYTES_PER_STAGED_VALUE = 256
"""What one value costs the staging statement, with headroom over what it was measured at.

``list(value ORDER BY timestep_index)`` holds every value of every series it groups, and
an ordered aggregate does not spill, so a batch too large passes the memory limit however
many threads it runs on. Each statement reads the parquet again, so a batch too small
costs another scan.

Measured on DuckDB 1.5.6, on the hardest layout, a parquet whose rows run timestep before
series, which is what a streamed write can leave. The largest batch that finished was
8,322,000 values under 1 GiB (129 bytes for each value) and 1,314,000 under 256 MiB
(204 bytes). The cost for each value rises as the limit falls, so this figure covers the
small end, and the derived batch finished at 256 MiB, at 1 GiB and at 4 GiB.
"""

_STAGED_BATCH = "staged_batch"

_IDENTITY_COLUMNS = SeriesIdentity._fields


def _build_stage_series_query(table: str) -> str:
    """``table`` names the batch of series this statement stages, and nothing else is
    read, so the lists it builds hold one batch of values."""
    return f"""
INSERT INTO {ATTACHED}.staging_value (staging_key, component_type, component_name, attribute,
                                     "values")
SELECT ?, component_type, component_name, attribute, list(value ORDER BY timestep_index)
FROM read_parquet({encode_sql_literal(SERIES_URL)})
SEMI JOIN {table} USING ({", ".join(_IDENTITY_COLUMNS)})
GROUP BY component_type, component_name, attribute
"""


@dataclass(frozen=True)
class PostgresqlAttachment:
    """What a DuckDB session needs to reach the warehouse's database."""

    url: str
    """A libpq connection URL: DuckDB's extension reads it, and never the driver's."""

    masked_url: str

    limits: DuckdbLimits

    @classmethod
    def build(cls, url: URL, limits: DuckdbLimits) -> PostgresqlAttachment:
        """libpq reads ``PGPASSWORD`` or a password file itself, as the driver does."""
        libpq = url.set(drivername=_LIBPQ_DRIVER)
        return cls(
            libpq.render_as_string(hide_password=False),
            libpq.render_as_string(hide_password=True),
            limits,
        )


def write_staged_series(
    attachment: PostgresqlAttachment, parquet: StoredObject, staging_key: str
) -> dict[SeriesIdentity, int]:
    """One staged row for each series of ``parquet``, in place of any rows a killed call
    left under the same key. Answers each series' length.

    Raises MisindexedSeriesError or UnstorableSeriesError before anything is staged."""
    lengths = ParquetSeriesReader(parquet, attachment.limits).read_lengths()
    validate_storable_series(lengths)
    batch_values = calculate_staged_batch_values(attachment.limits.memory_limit_bytes)
    with _open_attached(attachment, parquet) as connection:
        batches = _create_batch_tables(connection, build_staged_batches(lengths, batch_values))
        connection.execute("BEGIN")
        connection.execute(
            f"DELETE FROM {ATTACHED}.staging_value WHERE staging_key = ?", [staging_key]
        )
        for table in batches:
            connection.execute(_build_stage_series_query(table), [staging_key])
        connection.execute("COMMIT")
    return lengths


def _create_batch_tables(
    connection: duckdb.DuckDBPyConnection, batches: Sequence[Sequence[SeriesIdentity]]
) -> list[str]:
    """Before the transaction opens, because DuckDB lets one transaction write to one
    attached database, and these tables are not in the PostgreSQL one."""
    tables = []
    for position, batch in enumerate(batches):
        table = f"{_STAGED_BATCH}_{position}"
        _create_wanted_table(connection, batch, table)
        tables.append(table)
    return tables


def calculate_staged_batch_values(memory_limit_bytes: int) -> int:
    """How many values one staging statement may build lists for, under this limit."""
    return max(1, memory_limit_bytes // BYTES_PER_STAGED_VALUE)


def build_staged_batches(
    lengths: Mapping[SeriesIdentity, int], batch_values: int
) -> list[tuple[SeriesIdentity, ...]]:
    """The series of ``lengths`` in batches of at most ``batch_values`` values.

    A series longer than the batch on its own takes a batch of its own, because a series
    is the smallest thing one statement can stage.
    """
    batches: list[tuple[SeriesIdentity, ...]] = []
    held: list[SeriesIdentity] = []
    values = 0
    for identity in sorted(lengths):
        if held and values + lengths[identity] > batch_values:
            batches.append(tuple(held))
            held, values = [], 0
        held.append(identity)
        values += lengths[identity]
    if held:
        batches.append(tuple(held))
    return batches


def write_handover_objects(
    attachment: PostgresqlAttachment,
    handover: NetworkHandover,
    topology: dict[str, Any],
    row_ids: Sequence[int],
) -> None:
    """A write through a handover commits when its stream closes, so a caller whose call
    raises discards both objects."""
    with handover.open_topology_for_write() as stream:
        stream.write(json.dumps(topology, indent=2).encode("utf-8"))
    copy_series(attachment, handover.series, row_ids)


def copy_series(
    attachment: PostgresqlAttachment,
    target: StoredObject,
    row_ids: Sequence[int],
    window: TimestepWindow = WHOLE_AXIS,
) -> None:
    """The series value rows ``row_ids`` as one parquet object in ``SERIES_COLUMNS``,
    holding the timesteps ``window`` names alone."""
    with _open_attached(attachment, target) as connection:
        connection.execute(
            f"COPY ({_build_series_rows_query(row_ids, window)}) "
            f"TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
        )


def read_expression_aggregate(
    attachment: PostgresqlAttachment, plan: AggregatePlan, row_ids: Sequence[int]
) -> AggregateAnswer:
    """One formula worked out over the arrays this version holds, by unnesting them in the
    attached database, so none of a stored number becomes a Python object.

    ``row_ids`` names every value row the plan's leaves could read.
    """
    statement = build_aggregate_statement(plan)
    with _open_attached_without_parquet(attachment) as connection:
        _create_expression_views(connection, row_ids)
        found = read_aggregate_columns(connection, statement)
    return build_aggregate_answer(statement, found)


def _create_expression_views(connection: duckdb.DuckDBPyConnection, row_ids: Sequence[int]) -> None:
    """Each array is unnested over its own length, so a gap arrives as a row holding no
    number, which is what the series table declares."""
    rows = _build_series_rows_query(row_ids, WHOLE_AXIS) if row_ids else build_empty_series_select()
    connection.execute(f"CREATE VIEW {SERIES_TABLE} AS {rows}")
    connection.execute(f"CREATE VIEW {MEASURES_TABLE} AS {build_empty_measures_select()}")


@contextmanager
def _open_attached_without_parquet(
    attachment: PostgresqlAttachment,
) -> Iterator[duckdb.DuckDBPyConnection]:
    with _open_connection(attachment.limits) as connection:
        load_postgres(connection)
        _add_read_only_database(connection, attachment)
        yield connection


def _build_series_rows_query(row_ids: Sequence[int], window: TimestepWindow) -> str:
    """The database sends the window's numbers alone, as a slice of the stored array, and
    the index each number had comes back by adding the window's start to the slice's own.
    Each row id and each bound is an int, so the text they make is safe inside the literal.
    """
    held = (
        f"SELECT component_type, component_name, attribute, {_build_sliced_values(window)} "
        "FROM value "
        f"WHERE row_id = ANY('{{{','.join(str(int(row_id)) for row_id in row_ids)}}}'::bigint[])"
    )
    return (
        "SELECT component_type, component_name, attribute, "
        f'CAST(unnest(range(len("values"))) + '
        f"{normalise_timestep_index(window.start)} AS INTEGER) AS timestep_index, "
        'unnest("values") AS value '
        f"FROM postgres_query({encode_sql_literal(ATTACHED)}, {encode_sql_literal(held)})"
    )


def _build_sliced_values(window: TimestepWindow) -> str:
    """PostgreSQL numbers an array from 1 and takes an inclusive upper bound, so the
    half-open pair ``(start, stop)`` is the slice ``[start + 1:stop]``."""
    if window.is_whole_axis:
        return '"values"'
    lower = normalise_timestep_index(int(window.start) + 1)
    upper = "" if window.stop is None else str(normalise_timestep_index(window.stop))
    return f'"values"[{lower}:{upper}] AS "values"'


@contextmanager
def _open_attached(
    attachment: PostgresqlAttachment, parquet: StoredObject
) -> Iterator[duckdb.DuckDBPyConnection]:
    with _open_connection(attachment.limits, parquet) as connection:
        load_postgres(connection)
        _add_database(connection, attachment)
        yield connection


def _add_database(connection: duckdb.DuckDBPyConnection, attachment: PostgresqlAttachment) -> None:
    _add_database_with(connection, attachment, "TYPE postgres")


def _add_read_only_database(
    connection: duckdb.DuckDBPyConnection, attachment: PostgresqlAttachment
) -> None:
    """A read never writes through the attachment, so the session cannot."""
    _add_database_with(connection, attachment, "TYPE postgres, READ_ONLY")


def _add_database_with(
    connection: duckdb.DuckDBPyConnection, attachment: PostgresqlAttachment, options: str
) -> None:
    """DuckDB's error names the URL with its password, so ``from None`` also keeps the
    original error out of the traceback."""
    import duckdb

    try:
        connection.execute(f"ATTACH {encode_sql_literal(attachment.url)} AS {ATTACHED} ({options})")
    except duckdb.Error as error:
        raise type(error)(str(error).replace(attachment.url, attachment.masked_url)) from None
