"""A series change, staged to parquet without making a Python float.

A caller names series the way a run's outputs are keyed, in the plural url token the
framework declares. Storage keys them by the singular component type, so this module is
where the two spellings meet: it sits above the warehouse, which must never see a url
token, and below the transport, which must never see parquet.

DuckDB reads the numbers from the JSON text, so no number the caller sent becomes a
Python object on the way through. A caller that already holds a ``SeriesPatch`` is the
exception, because its numbers are Python floats before this module is reached at all.
"""

from __future__ import annotations

import itertools
import json
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING

from tz_ps_datawarehouse import (
    RefusedSeries,
    SeriesChange,
    SeriesChangeRefusedError,
    SeriesWriteResult,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    SERIES_COLUMNS,
    ExtendedFloat,
    NetworkKey,
    ObjectKey,
    SeriesIdentity,
    VersionInfo,
)
from tz_ps_ports import ObjectStore, StoredObject

from tz_ps_composer.component_type_spellings import ComponentTypeSpellings
from tz_ps_composer.errors import MalformedSeriesChangeError
from tz_ps_composer.series_patch_lines import iterate_series_lines

if TYPE_CHECKING:
    from duckdb import DuckDBPyConnection

SeriesPatch = Mapping[str, Mapping[str, Mapping[str, Sequence[ExtendedFloat] | None]]]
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

_CHANGE_SERIES = "change_series"

_CREATE_CHANGE_SERIES = f"""CREATE TABLE {_CHANGE_SERIES} (
    component_type VARCHAR,
    url_token VARCHAR,
    component_name VARCHAR,
    attribute VARCHAR,
    is_a_removal BOOLEAN,
    held DOUBLE[],
    null_index BIGINT,
    non_number_index BIGINT
)"""

_BATCH_BYTES = 8 * 1024 * 1024
"""The JSON text one insert parses, whatever the body's size."""

_BATCH_FILE = "batch.json"

_DEFAULT_MAXIMUM_OBJECT_SIZE = 16 * 1024 * 1024
"""DuckDB's own, kept as the floor so a batch of short lines reads with its usual buffer."""

_NUMBER_OF_VALUE = """CASE
    WHEN json_type(x) IN ('UBIGINT', 'BIGINT', 'DOUBLE') THEN CAST(x AS DOUBLE)
    WHEN CAST(x AS VARCHAR) = '"Infinity"' THEN CAST('inf' AS DOUBLE)
    WHEN CAST(x AS VARCHAR) = '"-Infinity"' THEN CAST('-inf' AS DOUBLE)
    WHEN CAST(x AS VARCHAR) = '"NaN"' THEN CAST('nan' AS DOUBLE)
END"""
"""One JSON value ``x`` as the number it stands for, or NULL when it stands for none."""


@dataclass(frozen=True)
class SeriesItem:
    """One series as the item route addresses it, by the url token the framework declares
    rather than the component type storage keys it by."""

    url_token: str
    attribute: str
    component_name: str


@dataclass(frozen=True)
class SeriesWriteSummary:
    """A series write as its caller addressed it: each series by url token, attribute
    and component name. ``version`` is the current one when ``created`` is False."""

    version: VersionInfo
    created: bool
    changed: tuple[SeriesItem, ...]
    unchanged: tuple[SeriesItem, ...]

    @classmethod
    def build_from_result(
        cls, result: SeriesWriteResult, spellings: ComponentTypeSpellings
    ) -> SeriesWriteSummary:
        return cls(
            result.version,
            result.created,
            _build_items(result.changed, spellings),
            _build_items(result.unchanged, spellings),
        )


def _build_items(
    identities: Iterable[SeriesIdentity], spellings: ComponentTypeSpellings
) -> tuple[SeriesItem, ...]:
    return tuple(
        SeriesItem(spellings.get_declared_type(component_type).url_token, attribute, name)
        for component_type, name, attribute in sorted(identities)
    )


@dataclass(frozen=True)
class SeriesChangeStaging:
    """Both objects live only for the call that made them. ``discard`` is what keeps that
    true, and the caller runs it whatever happened."""

    staged_json: StoredObject
    staged_parquet: StoredObject
    spellings: ComponentTypeSpellings
    limits: DuckdbLimits

    def discard(self) -> None:
        self.staged_json.discard()
        self.staged_parquet.discard()


@dataclass(frozen=True)
class SeriesStagingSpace:
    """The object store a change is staged in, and the budget DuckDB stages it within."""

    object_store: ObjectStore
    limits: DuckdbLimits

    def build_staging(
        self, staging_id: str, spellings: ComponentTypeSpellings
    ) -> SeriesChangeStaging:
        prefix = f"{STAGING_KEY_PREFIX}/{staging_id}"
        return SeriesChangeStaging(
            StoredObject(self.object_store, ObjectKey(f"{prefix}/{_JSON_OBJECT}")),
            StoredObject(self.object_store, ObjectKey(f"{prefix}/{_PARQUET_OBJECT}")),
            spellings,
            self.limits,
        )


def build_series_change(
    key: NetworkKey,
    staging: SeriesChangeStaging,
    content: Iterable[bytes] | SeriesPatch,
    item: SeriesItem | None = None,
) -> SeriesChange:
    """Stage the numbers of ``content`` to parquet.

    A patch is read a series at a time and inserted in batches of about
    ``_BATCH_BYTES``, so DuckDB never holds the whole body. Given ``item``, ``content``
    is that one series' ``{"values": [...]}``: it is written as one JSON object and staged
    as the patch naming it alone, so both are checked by the same statement. An item's
    ``values`` must hold a value: a removal is a delete, never an empty put.

    Raises MalformedSeriesChangeError when ``content`` is not a series patch (or not one
    item's values) or names no series, and SeriesChangeRefusedError when it names a url
    token the framework does not declare, names one series twice, or holds a null or a
    value that is not a number inside a series.
    """
    import duckdb

    # The scratch folder is removed after the connection closes, because Windows cannot
    # remove a file that is open.
    staging.limits.temp_directory.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=staging.limits.temp_directory) as scratch,
        duckdb.connect() as connection,
    ):
        _apply_limits(connection, staging.limits)
        _create_type_lookup_table(connection, staging.spellings)
        connection.execute(_CREATE_CHANGE_SERIES)
        try:
            if item is None:
                _write_patch_series(connection, key, Path(scratch) / _BATCH_FILE, content)
            else:
                _write_item_series(connection, key, staging, content, item)
        except (duckdb.ConversionException, duckdb.InvalidInputException) as malformed:
            raise MalformedSeriesChangeError(key, _build_reason(malformed)) from malformed
        _validate_the_change(key, connection, item is not None)
        _write_the_parquet(connection, staging.staged_parquet)
        return SeriesChange(staging.staged_parquet, _read_removed_series(connection))


def _write_patch_series(
    connection: DuckDBPyConnection,
    key: NetworkKey,
    batch_file: Path,
    content: Iterable[bytes] | SeriesPatch,
) -> None:
    """Each batch overwrites ``batch_file``, which the insert then reads.

    The lines are well formed apart from a series' own text, so a line DuckDB cannot read
    is a series that is not JSON. DuckDB's message would name the scratch file instead.
    """
    import duckdb

    lines = iterate_series_lines(key, _encode_as_json_chunks(content))
    while longest_line := _write_the_batch(batch_file, lines):
        try:
            connection.execute(
                _build_insert_statement(_build_patch_source(batch_file, longest_line))
            )
        except duckdb.InvalidInputException as malformed:
            raise MalformedSeriesChangeError(key, "a series is not a JSON array") from malformed


def _write_the_batch(batch_file: Path, lines: Iterator[bytes]) -> int:
    """At least ``_BATCH_BYTES`` of ``lines``, or whatever is left of them. Answers the
    length of the longest line written, and 0, writing nothing, when no line is left."""
    first = next(lines, None)
    if first is None:
        return 0
    written = 0
    longest = 0
    with batch_file.open("wb") as stream:
        for line in itertools.chain((first,), lines):
            stream.write(line)
            written += len(line)
            longest = max(longest, len(line))
            if written >= _BATCH_BYTES:
                break
    return longest


def _write_item_series(
    connection: DuckDBPyConnection,
    key: NetworkKey,
    staging: SeriesChangeStaging,
    content: Iterable[bytes] | SeriesPatch,
    item: SeriesItem,
) -> None:
    """DuckDB keys a filesystem by its protocol and refuses a second registration under
    that name, so the JSON's filesystem is unregistered before the parquet's is
    registered."""
    from tz_ps_duckdb_filesystem import PROTOCOL, SERIES_URL, StoredObjectFileSystem

    size = _write_the_json(staging, content)
    connection.register_filesystem(StoredObjectFileSystem(series=staging.staged_json))
    try:
        _validate_item_shape(key, connection, size)
        source = (
            "SELECT $1::VARCHAR AS url_token, $2::VARCHAR AS attribute, "
            "$3::VARCHAR AS component_name, NULL::DOUBLE[] AS numbers, "
            "CAST(json -> '$.values' AS JSON[]) AS value "
            f"FROM read_json_objects('{SERIES_URL}', maximum_object_size={size})"
        )
        connection.execute(
            _build_insert_statement(source),
            [item.url_token, item.attribute, item.component_name],
        )
    finally:
        connection.unregister_filesystem(PROTOCOL)


def _write_the_json(staging: SeriesChangeStaging, content: Iterable[bytes] | SeriesPatch) -> int:
    """Answers the count of bytes written."""
    written = 0
    with staging.staged_json.open_for_write() as stream:
        for chunk in _encode_as_json_chunks(content):
            stream.write(chunk)
            written += len(chunk)
    return written


def _encode_as_json_chunks(content: Iterable[bytes] | SeriesPatch) -> Iterable[bytes]:
    if isinstance(content, Mapping):
        return [json.dumps(content).encode("utf-8")]
    return content


def _apply_limits(connection: DuckDBPyConnection, limits: DuckdbLimits) -> None:
    for setting, value in limits.settings:
        connection.execute(f"SET {setting}='{value}'")


def _build_reason(error: Exception) -> str:
    """DuckDB appends the failing SQL after the first line, which a caller must not see."""
    return str(error).splitlines()[0].strip()


def _validate_item_shape(key: NetworkKey, connection: DuckDBPyConnection, size: int) -> None:
    """Checked before the item is staged: a missing or null ``values`` would otherwise
    stage as a removal."""
    from tz_ps_duckdb_filesystem import SERIES_URL

    found = connection.execute(
        "SELECT count(*), bool_and(coalesce(json_type(json) = 'OBJECT' "
        "AND json_keys(json) = ['values'] AND json_type(json, '$.values') = 'ARRAY', false)) "
        f"FROM read_json_objects('{SERIES_URL}', maximum_object_size={size})"
    ).fetchone()
    if not found or found[0] != 1 or not found[1]:
        raise MalformedSeriesChangeError(key, 'the body is not {"values": [...]}')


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


def _validate_the_change(key: NetworkKey, connection: DuckDBPyConnection, is_an_item: bool) -> None:
    if _read_named_series_count(connection) == 0:
        raise MalformedSeriesChangeError(key, "it names no series to write or remove")
    refused = [
        *(_list_empty_item_refusals(connection) if is_an_item else []),
        *_list_unknown_token_refusals(connection),
        *_list_repeated_series_refusals(connection),
        *_list_null_value_refusals(connection),
        *_list_non_number_refusals(connection),
    ]
    if refused:
        raise SeriesChangeRefusedError(key, refused)


def _read_named_series_count(connection: DuckDBPyConnection) -> int:
    found = connection.execute(f"SELECT count(*) FROM {_CHANGE_SERIES}").fetchone()
    return int(found[0]) if found else 0


def _list_empty_item_refusals(connection: DuckDBPyConnection) -> list[RefusedSeries]:
    found = connection.execute(
        f"SELECT component_type, component_name, attribute FROM {_CHANGE_SERIES} "
        "WHERE is_a_removal AND component_type IS NOT NULL"
    ).fetchall()
    return [
        RefusedSeries(_build_identity(*row), "the series holds no value; a delete removes a series")
        for row in found
    ]


def _list_unknown_token_refusals(connection: DuckDBPyConnection) -> list[RefusedSeries]:
    """Located by the caller's own spelling, because no component type answers it."""
    found = connection.execute(
        f"SELECT DISTINCT url_token, component_name, attribute FROM {_CHANGE_SERIES} "
        "WHERE component_type IS NULL ORDER BY ALL"
    ).fetchall()
    return [
        RefusedSeries(
            _build_identity(url_token, component_name, attribute),
            f"no component type is addressed as {url_token!r}",
        )
        for url_token, component_name, attribute in found
    ]


def _list_repeated_series_refusals(connection: DuckDBPyConnection) -> list[RefusedSeries]:
    """DuckDB keeps every entry of a repeated JSON key, so one series can arrive as both a
    write and a removal."""
    found = connection.execute(
        f"SELECT component_type, component_name, attribute, count(*) FROM {_CHANGE_SERIES} "
        "WHERE component_type IS NOT NULL GROUP BY ALL HAVING count(*) > 1 ORDER BY ALL"
    ).fetchall()
    return [
        RefusedSeries(
            _build_identity(component_type, component_name, attribute),
            f"the change names this series {count} times",
        )
        for component_type, component_name, attribute, count in found
    ]


def _list_null_value_refusals(connection: DuckDBPyConnection) -> list[RefusedSeries]:
    return [
        RefusedSeries(
            identity, f"the series holds null at timestep index {index}, where a number must be"
        )
        for identity, index in _list_first_indexes(connection, "null_index")
    ]


def _list_non_number_refusals(connection: DuckDBPyConnection) -> list[RefusedSeries]:
    return [
        RefusedSeries(
            identity,
            f"the series holds a value that is not a number at timestep index {index}; a "
            'value is a JSON number or one of "Infinity", "-Infinity" and "NaN"',
        )
        for identity, index in _list_first_indexes(connection, "non_number_index")
    ]


def _list_first_indexes(
    connection: DuckDBPyConnection, column: str
) -> list[tuple[SeriesIdentity, int]]:
    found = connection.execute(
        f"SELECT DISTINCT component_type, component_name, attribute, {column} "
        f"FROM {_CHANGE_SERIES} WHERE component_type IS NOT NULL AND {column} IS NOT NULL "
        "ORDER BY ALL"
    ).fetchall()
    return [
        (_build_identity(component_type, component_name, attribute), int(index))
        for component_type, component_name, attribute, index in found
    ]


def _build_identity(
    component_type: object, component_name: object, attribute: object
) -> SeriesIdentity:
    return SeriesIdentity(str(component_type), str(component_name), str(attribute))


def _write_the_parquet(connection: DuckDBPyConnection, parquet: StoredObject) -> None:
    from tz_ps_duckdb_filesystem import (
        PARQUET_COPY_OPTIONS,
        SERIES_URL,
        StoredObjectFileSystem,
    )

    connection.register_filesystem(StoredObjectFileSystem(series=parquet))
    # In insertion order the COPY held every value: 1.5 GB for ten million. Each row
    # carries its timestep index, so no reader depends on the order.
    connection.execute("SET preserve_insertion_order = false")
    columns = ", ".join(SERIES_COLUMNS)
    connection.execute(
        f"COPY (SELECT {columns} FROM ("
        "SELECT component_type, component_name, attribute, "
        "generate_subscripts(held, 1) - 1 AS timestep_index, unnest(held) AS value "
        f"FROM {_CHANGE_SERIES} WHERE NOT is_a_removal)) "
        f"TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})"
    )


def _read_removed_series(connection: DuckDBPyConnection) -> frozenset[SeriesIdentity]:
    found = connection.execute(
        f"SELECT component_type, component_name, attribute FROM {_CHANGE_SERIES} WHERE is_a_removal"
    ).fetchall()
    return frozenset(_build_identity(*row) for row in found)


def _build_patch_source(batch_file: Path, longest_line: int) -> str:
    """The lines ``iterate_series_lines`` wrote to ``batch_file``."""
    columns = "{'t': 'VARCHAR', 'a': 'VARCHAR', 'c': 'VARCHAR', 'n': 'DOUBLE[]', 'v': 'JSON'}"
    path = batch_file.as_posix().replace("'", "''")
    return (
        "SELECT t AS url_token, a AS attribute, c AS component_name, n AS numbers, "
        "CAST(v AS JSON[]) AS value "
        f"FROM read_json('{path}', format = 'newline_delimited', columns = {columns}, "
        f"maximum_object_size = {max(longest_line + 1, _DEFAULT_MAXIMUM_OBJECT_SIZE)})"
    )


def _build_insert_statement(source: str) -> str:
    """Inserts a row into ``change_series`` for each series ``source`` names, under both
    its url token and its component type, holding its numbers as one list.

    ``source`` answers ``url_token``, ``attribute``, ``component_name`` and the series as
    either ``numbers``, a ``DOUBLE[]`` read from text that holds numbers alone, or
    ``value``, a ``JSON[]``. Both are NULL for a removal.

    A url token the framework does not declare answers a NULL component type, which
    ``_list_unknown_token_refusals`` refuses.

    Each value of ``value`` is read as JSON and converted here, not cast to DOUBLE with
    the series: that cast takes ``true``, ``"1.5"`` and ``"inf"`` as numbers. A value that
    is neither a JSON number nor one of the three sentinels converts to NULL, and
    ``non_number_index`` says where, apart from a null the body sent.
    """
    return f"""
    INSERT INTO {_CHANGE_SERIES}
    WITH components AS ({source})
    SELECT {_TYPE_LOOKUP_TABLE}.component_type,
           components.url_token,
           components.component_name,
           components.attribute,
           coalesce(len(components.numbers), len(components.value), 0) = 0,
           coalesce(
               components.numbers,
               list_transform(components.value, lambda x: {_NUMBER_OF_VALUE}),
               CAST([] AS DOUBLE[])
           ),
           list_position(components.value, NULL) - 1,
           list_position(
               list_transform(
                   components.value,
                   lambda x: x IS NOT NULL AND ({_NUMBER_OF_VALUE}) IS NULL
               ),
               true
           ) - 1
    FROM components
    LEFT JOIN {_TYPE_LOOKUP_TABLE} ON {_TYPE_LOOKUP_TABLE}.url_token = components.url_token
    """
