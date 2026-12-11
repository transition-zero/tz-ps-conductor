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
import re
from abc import ABC, abstractmethod
from collections.abc import Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, cast, override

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

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import MalformedSeriesChangeError
from tz_ps_conductor.series_patch_lines import (
    SeriesLine,
    iterate_item_lines,
    iterate_series_lines,
)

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

_CHECK_LINE = (
    "SELECT CAST(json_extract_string(j, '$.s') AS DOUBLE[]), CAST(j -> '$.v' AS JSON[]) "
    "FROM (SELECT CAST(? AS JSON) AS j)"
)
"""Reads one line as the batch insert does, so a line it refuses is the one to name."""

_JSON_REASON = re.compile(r"of input: (.*?)\.?\s+Input:")

_NAME = re.compile(rb'"(?:[^"\\]|\\.)*"')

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
class SeriesChangeTable:
    """The table of one series change, which every source of the change writes into
    before one check reads them all."""

    key: NetworkKey
    connection: DuckDBPyConnection
    scratch: Path
    limits: DuckdbLimits
    """The budget ``connection`` was opened within, which a source sizes its batches from."""

    def write_rows(self, query: str) -> None:
        """A row for each series the SQL ``query`` answers. ``query`` answers
        ``url_token``, ``attribute`` and ``component_name`` as ``VARCHAR``, and the series
        as ``numbers``, a ``DOUBLE[]``, or as ``value``, a ``JSON[]`` of JSON numbers and
        the strings ``"Infinity"``, ``"-Infinity"`` and ``"NaN"``. ``numbers`` is read when
        it holds a value, and ``value`` otherwise; a row whose two are both NULL or empty
        removes its series."""
        self.connection.execute(_build_insert_statement(query))


class SeriesSource(ABC):
    @abstractmethod
    def write_into(self, table: SeriesChangeTable) -> None:
        """Write a row into ``table`` for each series this source names, through
        ``table.write_rows``, without making a Python float of a value it reads. A source
        refuses what it cannot read, such as a cell that does not parse, with an error of
        its own, and writes no row for a series it leaves as it is.

        Once every source is in, ``table`` refuses a url token no type answers, a series
        named twice, a NULL in ``numbers`` or ``value``, and an element of ``value`` that
        is not a number.
        """


@dataclass(frozen=True)
class InlineSeriesPatch(SeriesSource):
    content: Iterable[bytes] | SeriesPatch

    @override
    def write_into(self, table: SeriesChangeTable) -> None:
        lines = iterate_series_lines(table.key, _encode_as_json_chunks(self.content))
        _write_series_lines(table, lines)


@dataclass(frozen=True)
class _ItemValues(SeriesSource):
    """One series' ``{"values": [...]}``, as the item route sends it."""

    item: SeriesItem
    chunks: Iterable[bytes]

    @override
    def write_into(self, table: SeriesChangeTable) -> None:
        item = self.item
        lines = iterate_item_lines(
            table.key, item.url_token, item.attribute, item.component_name, self.chunks
        )
        _write_series_lines(table, lines)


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
    """The staged object lives only for the call that made it. ``discard`` is what keeps
    that true, and the caller runs it whatever happened."""

    staged_parquet: StoredObject
    spellings: ComponentTypeSpellings
    limits: DuckdbLimits

    def discard(self) -> None:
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
            StoredObject(self.object_store, ObjectKey(f"{prefix}/{_PARQUET_OBJECT}")),
            spellings,
            self.limits,
        )


def build_series_change(
    key: NetworkKey,
    staging: SeriesChangeStaging,
    content: Iterable[bytes] | SeriesPatch | Sequence[SeriesSource],
    item: SeriesItem | None = None,
) -> SeriesChange:
    """Stage the numbers of ``content`` to parquet.

    ``content`` is a list of sources, or the one inline patch an ``InlineSeriesPatch``
    holds. Every source writes into one table, and one check reads them all, so a series
    two sources name is refused as a body naming it twice is.

    A patch is read a series at a time and inserted in batches of about
    ``_BATCH_BYTES``, so DuckDB never holds the whole body. Given ``item``, ``content``
    is that one series' ``{"values": [...]}``, staged as the patch naming it alone, so
    both are checked by the same statement. An item's ``values`` must hold a value: a
    removal is a delete, never an empty put.

    Raises UnknownComponentTypeError when ``item`` names a url token the framework does
    not declare, MalformedSeriesChangeError when ``content`` is not a series patch (or not
    one item's values) or names no series, and SeriesChangeRefusedError when it names a
    url token the framework does not declare, names one series twice, or holds a null or a
    value that is not a number inside a series.
    """
    sources = _build_sources(content, item)
    if item is not None:
        staging.spellings.get_component_type_by_url_token(item.url_token)
    # The scratch folder is removed after the connection closes, because Windows cannot
    # remove a file that is open.
    staging.limits.temp_directory.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=staging.limits.temp_directory) as scratch,
        open_limited_connection(staging.limits) as connection,
    ):
        _create_type_lookup_table(connection, staging.spellings)
        connection.execute(_CREATE_CHANGE_SERIES)
        table = SeriesChangeTable(key, connection, Path(scratch), staging.limits)
        for source in sources:
            source.write_into(table)
        _validate_the_change(key, connection, item is not None)
        _write_the_parquet(connection, staging.staged_parquet)
        return SeriesChange(staging.staged_parquet, _read_removed_series(connection))


def _build_sources(
    content: Iterable[bytes] | SeriesPatch | Sequence[SeriesSource], item: SeriesItem | None
) -> list[SeriesSource]:
    """A sequence whose first item is a source is a list of sources; any other content,
    an empty list included, is the chunks of one body."""
    if isinstance(content, Sequence) and content and isinstance(content[0], SeriesSource):
        if not all(isinstance(source, SeriesSource) for source in content):
            raise TypeError("every item of a list of sources is a SeriesSource")
        if item is not None:
            raise TypeError("an item's content is the bytes of its values, not a list of sources")
        return list(content)
    chunks = cast("Iterable[bytes] | SeriesPatch", content)
    if item is None:
        return [InlineSeriesPatch(chunks)]
    return [_ItemValues(item, _encode_as_json_chunks(chunks))]


def _write_series_lines(table: SeriesChangeTable, lines: Iterator[SeriesLine]) -> None:
    """Each batch overwrites the one batch file, which the insert then reads."""
    import duckdb

    batch_file = table.scratch / _BATCH_FILE
    while longest_line := _write_the_batch(batch_file, lines):
        try:
            table.write_rows(_build_patch_source(batch_file, longest_line))
        except (duckdb.ConversionException, duckdb.InvalidInputException) as malformed:
            reason = _find_unreadable_series_reason(table.connection, batch_file)
            raise MalformedSeriesChangeError(
                table.key, reason or _build_reason(malformed)
            ) from malformed


def _find_unreadable_series_reason(connection: DuckDBPyConnection, batch_file: Path) -> str | None:
    """The first series of the batch DuckDB cannot read, named as the body spelled it,
    with DuckDB's reason. The lines are well formed apart from a series' own text, so it
    is that series' fault; DuckDB's message for the batch names the scratch file instead.
    """
    import duckdb

    with batch_file.open("rb") as stream:
        for line in stream:
            try:
                connection.execute(_CHECK_LINE, [line.decode("utf-8", "replace")])
            except (duckdb.ConversionException, duckdb.InvalidInputException) as refused:
                return f"the series {_build_line_names(line)} cannot be read: " + _build_detail(
                    refused
                )
    return None


def _build_detail(error: Exception) -> str:
    """DuckDB's reason alone: its message also quotes the line and an offset into it,
    which the caller never sent."""
    reason = _build_reason(error).split(" Error: ", 1)[-1]
    found = _JSON_REASON.search(reason)
    return found.group(1) if found else reason.split("  Input:", 1)[0].rstrip(".")


def _build_line_names(line: bytes) -> str:
    """The url token, attribute and component name at the front of a line, as the body
    spelled them."""
    names = []
    position = 0
    for _ in range(3):
        position = line.index(b":", position) + 1
        found = _NAME.match(line, position)
        if found is None:
            break
        names.append(found.group().decode("utf-8", "replace"))
        position = found.end()
    return "/".join(name.strip('"') for name in names)


def _write_the_batch(batch_file: Path, lines: Iterator[SeriesLine]) -> int:
    """At least ``_BATCH_BYTES`` of ``lines``, or whatever is left of them. Answers the
    length of the longest line written, and 0, writing nothing, when no line is left."""
    first = next(lines, None)
    if first is None:
        return 0
    written = 0
    longest = 0
    with batch_file.open("wb") as stream:
        for line in itertools.chain((first,), lines):
            length = 0
            for part in line:
                stream.write(part)
                length += len(part)
            written += length
            longest = max(longest, length)
            if written >= _BATCH_BYTES:
                break
    return longest


def _encode_as_json_chunks(content: Iterable[bytes] | SeriesPatch) -> Iterable[bytes]:
    if isinstance(content, Mapping):
        return [json.dumps(content).encode("utf-8")]
    return content


@contextmanager
def open_limited_connection(limits: DuckdbLimits) -> Iterator[DuckDBPyConnection]:
    """A connection inside the memory budget, spilling into a folder of its own, which
    goes after it closes.

    Two connections that share a spill folder write the same file names, so one of them
    answers "Corrupt temporary file" or fails to remove a block while the other still
    runs. Nothing serialises these reads: each request opens its own connection, and so
    does a second process on the same storage root.
    """
    import duckdb

    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=limits.temp_directory) as spilling,
        duckdb.connect() as connection,
    ):
        for statement in limits.build_statements_in(Path(spilling)):
            connection.execute(statement)
        yield connection


def _build_reason(error: Exception) -> str:
    """DuckDB appends the failing SQL after the first line, which a caller must not see."""
    return str(error).splitlines()[0].strip()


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
    columns = (
        "{'t': 'VARCHAR', 'a': 'VARCHAR', 'c': 'VARCHAR', "
        "'n': 'DOUBLE[]', 's': 'VARCHAR', 'v': 'JSON'}"
    )
    path = batch_file.as_posix().replace("'", "''")
    return (
        "SELECT t AS url_token, a AS attribute, c AS component_name, "
        "coalesce(n, CAST(s AS DOUBLE[])) AS numbers, CAST(v AS JSON[]) AS value "
        f"FROM read_json('{path}', format = 'newline_delimited', columns = {columns}, "
        f"maximum_object_size = {max(longest_line + 1, _DEFAULT_MAXIMUM_OBJECT_SIZE)})"
    )


def _build_insert_statement(source: str) -> str:
    """Inserts a row into ``change_series`` for each series ``source`` names, under both
    its url token and its component type, holding its numbers as one list.

    ``source`` answers ``url_token``, ``attribute``, ``component_name`` and the series as
    either ``numbers``, a ``DOUBLE[]``, or ``value``, a ``JSON[]``. Both are NULL or empty
    for a removal. ``null_index`` says where the first NULL of either is.

    A url token the framework does not declare answers a NULL component type, which
    ``_list_unknown_token_refusals`` refuses.

    Each value of ``value`` is read as JSON and converted here, not cast to DOUBLE with
    the series: that cast takes ``true``, ``"1.5"`` and ``"inf"`` as numbers. A value that
    is neither a JSON number nor one of the three sentinels converts to NULL, and
    ``non_number_index`` says where, apart from a null the body sent.
    """
    return f"""
    INSERT INTO {_CHANGE_SERIES}
    WITH given AS ({source}),
    components AS (
        SELECT url_token, attribute, component_name,
               CASE WHEN len(numbers) > 0 THEN numbers END AS numbers,
               CASE WHEN len(value) > 0 THEN value END AS value
        FROM given
    )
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
           coalesce(
               list_position(components.value, NULL),
               list_position(components.numbers, NULL)
           ) - 1,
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
