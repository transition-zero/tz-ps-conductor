"""A series change, staged to parquet without making a Python float.

A caller names series the way a run's outputs are keyed, in the plural url token the
framework declares. Storage keys them by the singular component type, so this module is
where the two spellings meet: it sits above the warehouse, which must never see a url
token, and below the transport, which must never see parquet.

DuckDB reads the staged JSON, so no number the caller sent becomes a Python object on the
way through. A caller that already holds a ``SeriesPatch`` is the exception, because its
numbers are Python floats before this module is reached at all.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

from tz_ps_datawarehouse import RefusedSeries, SeriesChange, SeriesChangeRefusedError
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import SERIES_COLUMNS, NetworkKey, ObjectKey, SeriesIdentity
from tz_ps_ports import ObjectStore, StoredObject

from tz_ps_composer.component_type_spellings import ComponentTypeSpellings

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

SeriesPatch = Mapping[str, Mapping[str, Mapping[str, Sequence[float] | None]]]
"""Url token, then attribute, then component name, then the series or ``None``.

``{"generators": {"p_max_pu": {"gas": [0.1, 0.2]}}}`` sets one series. ``None`` and an
empty sequence each remove the series that the three keys name.
"""

STAGING_KEY_PREFIX = "upload"
"""Never the runner's ``handover`` prefix: the sweep that discards a handover whose job
is gone would delete a staged object, and a change names no job."""

_JSON_OBJECT = "series.json"

_PARQUET_OBJECT = "series.parquet"

_TYPE_LOOKUP_TABLE = "type_lookup_table"

_CHANGE_ROWS = "change_rows"


@dataclass(frozen=True)
class SeriesChangeStaging:
    """Both objects live only for the call that made them. ``discard`` is what keeps that
    true, and the caller runs it whatever happened."""

    staged_json: StoredObject
    staged_parquet: StoredObject
    spellings: ComponentTypeSpellings
    limits: DuckdbLimits

    @classmethod
    def build_under(
        cls,
        object_store: ObjectStore,
        prefix: str,
        spellings: ComponentTypeSpellings,
        limits: DuckdbLimits,
    ) -> SeriesChangeStaging:
        return cls(
            StoredObject(object_store, ObjectKey(f"{prefix}/{_JSON_OBJECT}")),
            StoredObject(object_store, ObjectKey(f"{prefix}/{_PARQUET_OBJECT}")),
            spellings,
            limits,
        )

    def discard(self) -> None:
        self.staged_json.discard()
        self.staged_parquet.discard()


def build_series_change(
    key: NetworkKey, staging: SeriesChangeStaging, content: Iterable[bytes] | SeriesPatch
) -> SeriesChange:
    """Write ``content`` as one JSON object, then stage its numbers to parquet.

    Raises SeriesChangeRefusedError when ``content`` names a url token the framework does
    not declare, for a write and a removal alike.
    """
    import duckdb

    _write_the_json(staging, content)
    with duckdb.connect() as connection:
        _apply_limits(connection, staging.limits)
        _create_change_rows(connection, staging)
        _validate_url_tokens(key, connection)
        _write_the_parquet(connection, staging.staged_parquet)
        return SeriesChange(staging.staged_parquet, _read_removed_series(connection))


def _write_the_json(staging: SeriesChangeStaging, content: Iterable[bytes] | SeriesPatch) -> None:
    with staging.staged_json.open_for_write() as stream:
        for chunk in _encode_as_json_chunks(content):
            stream.write(chunk)


def _encode_as_json_chunks(content: Iterable[bytes] | SeriesPatch) -> Iterable[bytes]:
    if isinstance(content, Mapping):
        return [json.dumps(content).encode("utf-8")]
    return content


def _apply_limits(connection: DuckDBPyConnection, limits: DuckdbLimits) -> None:
    for setting, value in limits.settings:
        connection.execute(f"SET {setting}='{value}'")


def _create_change_rows(connection: DuckDBPyConnection, staging: SeriesChangeStaging) -> None:
    """DuckDB keys a filesystem by its protocol and refuses a second registration under
    that name, so the JSON's filesystem is unregistered before the parquet's is
    registered."""
    from tz_ps_duckdb_filesystem import PROTOCOL, StoredObjectFileSystem

    _create_type_lookup_table(connection, staging.spellings)
    connection.register_filesystem(StoredObjectFileSystem(series=staging.staged_json))
    connection.execute(_build_change_rows_statement())
    connection.unregister_filesystem(PROTOCOL)


def _create_type_lookup_table(
    connection: DuckDBPyConnection, spellings: ComponentTypeSpellings
) -> None:
    connection.execute(
        f"CREATE TABLE {_TYPE_LOOKUP_TABLE} (url_token VARCHAR, component_type VARCHAR)"
    )
    rows = [
        (component_type.url_token, component_type.name)
        for component_type in spellings.declared_types
    ]
    if rows:
        connection.executemany(f"INSERT INTO {_TYPE_LOOKUP_TABLE} VALUES (?, ?)", rows)


def _validate_url_tokens(key: NetworkKey, connection: DuckDBPyConnection) -> None:
    unknown = connection.execute(
        f"SELECT DISTINCT url_token, component_name, attribute FROM {_CHANGE_ROWS} "
        "WHERE component_type IS NULL ORDER BY ALL"
    ).fetchall()
    if unknown:
        raise SeriesChangeRefusedError(key, [_build_unknown_token_refusal(*row) for row in unknown])


def _build_unknown_token_refusal(
    url_token: str, component_name: str, attribute: str
) -> RefusedSeries:
    """Located by the caller's own spelling, because no component type answers it."""
    return RefusedSeries(
        SeriesIdentity(str(url_token), str(component_name), str(attribute)),
        f"no component type is addressed as {url_token!r}",
    )


def _write_the_parquet(connection: DuckDBPyConnection, parquet: StoredObject) -> None:
    from tz_ps_duckdb_filesystem import (
        PARQUET_COPY_OPTIONS,
        SERIES_URL,
        StoredObjectFileSystem,
    )

    connection.register_filesystem(StoredObjectFileSystem(series=parquet))
    columns = ", ".join(SERIES_COLUMNS)
    connection.execute(
        f"COPY (SELECT {columns} FROM {_CHANGE_ROWS} WHERE NOT is_a_removal) "
        f"TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
    )


def _read_removed_series(connection: DuckDBPyConnection) -> frozenset[SeriesIdentity]:
    found = connection.execute(
        f"SELECT component_type, component_name, attribute FROM {_CHANGE_ROWS} WHERE is_a_removal"
    ).fetchall()
    return frozenset(
        SeriesIdentity(str(component_type), str(component_name), str(attribute))
        for component_type, component_name, attribute in found
    )


def _build_change_rows_statement() -> str:
    """One row for each number of a series to write, and one row for each removal, in
    the storage spelling.

    The document is cast to a nested MAP once and then unnested. Do not carry the raw
    JSON value through the levels instead: it is one blob per row, so the cost grows
    with the series count times the document size, and a year of hourly values for forty
    generators exhausts the DuckDB memory limit.

    A url token the framework does not declare answers a NULL component type, which
    ``_validate_url_tokens`` refuses.
    """
    from tz_ps_duckdb_filesystem import SERIES_URL

    return f"""
    CREATE TABLE {_CHANGE_ROWS} AS
    WITH document AS (
        SELECT json::MAP(VARCHAR, MAP(VARCHAR, MAP(VARCHAR, DOUBLE[]))) AS body
        FROM read_json_objects('{SERIES_URL}')
    ),
         tokens AS (SELECT unnest(map_entries(body)) AS token FROM document),
         attributes AS (
             SELECT token.key AS url_token, unnest(map_entries(token.value)) AS attribute
             FROM tokens
         ),
         components AS (
             SELECT url_token, attribute.key AS attribute,
                    unnest(map_entries(attribute.value)) AS component
             FROM attributes
         ),
         typed AS (
             SELECT {_TYPE_LOOKUP_TABLE}.component_type AS component_type,
                    components.url_token AS url_token,
                    components.component.key AS component_name,
                    components.attribute AS attribute,
                    components.component.value IS NULL
                        OR len(components.component.value) = 0 AS is_a_removal,
                    coalesce(components.component.value, CAST([] AS DOUBLE[])) AS held
             FROM components
             LEFT JOIN {_TYPE_LOOKUP_TABLE}
                 ON {_TYPE_LOOKUP_TABLE}.url_token = components.url_token
         )
    SELECT component_type, url_token, component_name, attribute, is_a_removal,
           generate_subscripts(held, 1) - 1 AS timestep_index,
           unnest(held) AS value
    FROM typed
    WHERE NOT is_a_removal
    UNION ALL
    SELECT component_type, url_token, component_name, attribute, is_a_removal, NULL, NULL
    FROM typed
    WHERE is_a_removal
    """
