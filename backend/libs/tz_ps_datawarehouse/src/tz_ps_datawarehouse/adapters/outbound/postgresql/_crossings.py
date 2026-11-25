"""The DuckDB side of a handover (design section 8): one DuckDB session that holds a
parquet object and the PostgreSQL database, attached through DuckDB's ``postgres``
extension. DuckDB opens its own connection to PostgreSQL, so what it writes commits in a
transaction of its own: a parquet's series go to the staging table, and the application's
transaction moves them from there."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sqlalchemy.engine import URL
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import SeriesIdentity
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_change_validation import (
    validate_storable_series,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    _open_connection,
)
from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound.postgresql.bundled_extension import load_postgres
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

ATTACHED = "pg"
"""The name the PostgreSQL database takes inside the DuckDB session."""

_LIBPQ_DRIVER = "postgresql"

_STAGE_SERIES = f"""
INSERT INTO {ATTACHED}.staging_value (staging_key, component_type, component_name, attribute,
                                     "values")
SELECT ?, component_type, component_name, attribute, list(value ORDER BY timestep_index)
FROM read_parquet({encode_sql_literal(SERIES_URL)})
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
    with _open_attached(attachment, parquet) as connection:
        connection.execute("BEGIN")
        connection.execute(
            f"DELETE FROM {ATTACHED}.staging_value WHERE staging_key = ?", [staging_key]
        )
        connection.execute(_STAGE_SERIES, [staging_key])
        connection.execute("COMMIT")
    return lengths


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
    attachment: PostgresqlAttachment, target: StoredObject, row_ids: Sequence[int]
) -> None:
    """The series value rows ``row_ids`` as one parquet object in ``SERIES_COLUMNS``."""
    with _open_attached(attachment, target) as connection:
        connection.execute(
            f"COPY ({_build_series_rows_query(row_ids)}) "
            f"TO {encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
        )


def copy_series_window(
    attachment: PostgresqlAttachment,
    target: Path,
    row_ids: Sequence[int],
    offset: int,
    end: int | None,
) -> None:
    """As ``copy_series``, to a local file, keeping the snapshots from ``offset`` to ``end``
    alone. PostgreSQL slices each array, so no other snapshot leaves it."""
    with _open_attached(attachment) as connection:
        connection.execute(
            f"COPY ({_build_series_rows_query(row_ids, offset, end)}) "
            f"TO {encode_sql_literal(target.as_posix())} ({PARQUET_COPY_OPTIONS})"
        )


def _build_series_rows_query(
    row_ids: Sequence[int], offset: int = 0, end: int | None = None
) -> str:
    held = _build_held_series_query(row_ids, offset, end)
    return (
        "SELECT component_type, component_name, attribute, "
        f'CAST(unnest(range(len("values"))) + {int(offset)} AS INTEGER) AS timestep_index, '
        'unnest("values") AS value '
        f"FROM postgres_query({encode_sql_literal(ATTACHED)}, {encode_sql_literal(held)})"
    )


def _build_held_series_query(row_ids: Sequence[int], offset: int, end: int | None) -> str:
    """Each row id and bound is an int, so what it makes is safe inside the literal. An
    array slice counts from 1 and keeps both its ends."""
    values = (
        '"values"'
        if offset == 0 and end is None
        else f'"values"[{int(offset) + 1}:{"" if end is None else int(end)}]'
    )
    return (
        f'SELECT component_type, component_name, attribute, {values} AS "values" FROM value '
        f"WHERE row_id = ANY('{{{','.join(str(int(row_id)) for row_id in row_ids)}}}'::bigint[])"
    )


@contextmanager
def _open_attached(
    attachment: PostgresqlAttachment, parquet: StoredObject | None = None
) -> Iterator[duckdb.DuckDBPyConnection]:
    with _open_connection(attachment.limits, parquet) as connection:
        load_postgres(connection)
        _add_database(connection, attachment)
        yield connection


def _add_database(connection: duckdb.DuckDBPyConnection, attachment: PostgresqlAttachment) -> None:
    """DuckDB's error names the URL with its password, so ``from None`` also keeps the
    original error out of the traceback."""
    import duckdb

    try:
        connection.execute(
            f"ATTACH {encode_sql_literal(attachment.url)} AS {ATTACHED} (TYPE postgres)"
        )
    except duckdb.Error as error:
        raise type(error)(str(error).replace(attachment.url, attachment.masked_url)) from None
