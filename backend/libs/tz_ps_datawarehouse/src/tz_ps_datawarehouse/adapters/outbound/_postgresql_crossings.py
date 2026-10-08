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
from typing import TYPE_CHECKING, Any

from sqlalchemy.engine import URL
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL
from tz_ps_models import SeriesIdentity
from tz_ps_ports import NetworkHandover, StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    ParquetSeriesReader,
    _encode_sql_literal,
    _open_connection,
)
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
FROM read_parquet({_encode_sql_literal(SERIES_URL)})
GROUP BY component_type, component_name, attribute
"""

_STAGE_ARCHIVED_SERIES = f"""
INSERT INTO {ATTACHED}.staging_value (staging_key, component_type, component_name, attribute,
                                     "values")
SELECT ?, component_type, component_name, attribute, "values"
FROM read_parquet({_encode_sql_literal(SERIES_URL)})
WHERE list_contains(?, row_id)
"""


@dataclass(frozen=True)
class PostgresqlAttachment:
    """What a DuckDB session needs to reach the warehouse's database."""

    url: str
    """A libpq connection URL: DuckDB's extension reads it, and never the driver's."""

    limits: DuckdbLimits

    @classmethod
    def build(cls, url: URL, limits: DuckdbLimits) -> PostgresqlAttachment:
        """libpq reads ``PGPASSWORD`` or a password file itself, as the driver does."""
        libpq = url.set(drivername=_LIBPQ_DRIVER).render_as_string(hide_password=False)
        return cls(libpq, limits)


def stage_series(
    attachment: PostgresqlAttachment, parquet: StoredObject, staging_key: str
) -> dict[SeriesIdentity, int]:
    """One staged row for each series of ``parquet``, in place of any rows a killed call
    left under the same key. Answers each series' length.

    Raises MisindexedSeriesError before anything is staged."""
    lengths = ParquetSeriesReader(parquet, attachment.limits).read_lengths()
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
            f"TO {_encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
        )


def write_archive_object(
    attachment: PostgresqlAttachment, target: StoredObject, row_ids: Sequence[int]
) -> None:
    """The value rows ``row_ids`` as one parquet object, one row each, with their row id,
    so a restore finds each row again."""
    held = (
        'SELECT row_id, component_type, component_name, attribute, "values" FROM value '
        f"WHERE {_build_row_ids_condition(row_ids)}"
    )
    with _open_attached(attachment, target) as connection:
        connection.execute(
            f"COPY (SELECT * FROM postgres_query({_encode_sql_literal(ATTACHED)}, "
            f"{_encode_sql_literal(held)})) "
            f"TO {_encode_sql_literal(SERIES_URL)} ({PARQUET_COPY_OPTIONS})"
        )


def stage_archived_series(
    attachment: PostgresqlAttachment, source: StoredObject, staging_key: str, row_ids: list[int]
) -> None:
    """The rows ``row_ids`` of the archive object ``source`` into the staging table."""
    with _open_attached(attachment, source) as connection:
        connection.execute(_STAGE_ARCHIVED_SERIES, [staging_key, row_ids])


def _build_series_rows_query(row_ids: Sequence[int]) -> str:
    held = (
        'SELECT component_type, component_name, attribute, "values" FROM value '
        f"WHERE {_build_row_ids_condition(row_ids)}"
    )
    return (
        "SELECT component_type, component_name, attribute, "
        'CAST(unnest(range(len("values"))) AS INTEGER) AS timestep_index, '
        'unnest("values") AS value '
        f"FROM postgres_query({_encode_sql_literal(ATTACHED)}, {_encode_sql_literal(held)})"
    )


def _build_row_ids_condition(row_ids: Sequence[int]) -> str:
    """Each row id is an int, so the list it makes is safe inside the literal."""
    return f"row_id = ANY('{{{','.join(str(int(row_id)) for row_id in row_ids)}}}'::bigint[])"


@contextmanager
def _open_attached(
    attachment: PostgresqlAttachment, parquet: StoredObject
) -> Iterator[duckdb.DuckDBPyConnection]:
    """``INSTALL`` downloads the extension only where it is not installed yet; the release
    image installs it when it is built."""
    with _open_connection(attachment.limits, parquet) as connection:
        connection.execute("INSTALL postgres")
        connection.execute("LOAD postgres")
        connection.execute(
            f"ATTACH {_encode_sql_literal(attachment.url)} AS {ATTACHED} (TYPE postgres)"
        )
        yield connection
