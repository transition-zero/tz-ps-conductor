"""Where a series' numbers physically sit, and how a stored document says which."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from shutil import rmtree
from typing import TYPE_CHECKING, Any, Protocol

from tz_ps_duckdb_filesystem import SERIES, HandoverFileSystem
from tz_ps_models import SERIES_COLUMNS, list_component_keys
from tz_ps_ports import NetworkHandover

from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

_INLINE = "inline"
_PARQUET = "parquet"

_FORM = "form"
_LENGTH = "length"
_VALUES = "values"
_PARAMETERS = "parameters"

_COLUMN_TYPES = {
    "component_type": "VARCHAR",
    "component_name": "VARCHAR",
    "attribute": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
}

_PARTITION_BY = ("component_type", "attribute")

_IDENTITY_COLUMNS = ("component_type", "component_name", "attribute")

_FROM_THE_HANDOVER = "wanted_from_the_handover"

_FROM_THE_PARENT = "wanted_from_the_parent"
"""Two selections can be live in one statement, so each names its own table."""

_READ_CHUNK_ROWS = 100_000
"""Rows per fetch. Whole-result fetchall built about four times the memory of the
values it produced, and nothing needs the rows at once."""

Row = tuple[str, str, str, int, float]

SeriesIdentity = tuple[str, str, str]
"""Component type, component name and attribute: what names one series."""


@dataclass(frozen=True)
class HandoverSelection:
    """The handover a solve wrote, and which of its series this version keeps in
    parquet."""

    handover: NetworkHandover
    identities: list[SeriesIdentity]


@dataclass(frozen=True)
class CarriedSelection:
    """The parquet of the version this document was authored from, and which of its
    series the new version keeps."""

    dataset: StoredSeries
    identities: list[SeriesIdentity]

    @classmethod
    def build_if_any(
        cls, dataset: StoredSeries | None, identities: Sequence[SeriesIdentity]
    ) -> CarriedSelection | None:
        if dataset is None or not identities:
            return None
        return cls(dataset, list(identities))


@dataclass(frozen=True)
class SplitDocument:
    document: dict[str, Any]
    """Every series tagged with the form it took."""

    rows: list[Row]
    """One row per single number, for every series that left the document."""

    handover: HandoverSelection | None = None
    """What a solve wrote, which the version copies from parquet to parquet."""

    carried: list[SeriesIdentity] = field(default_factory=list)
    """Series the document already held in parquet before this split, so this split
    produced no row for them. A new version must copy each one from the version the
    document came from, or it names numbers that nothing holds."""


def build_split_document(
    network: dict[str, Any], max_inline_length: int | None = None
) -> SplitDocument:
    """Tag every series with its form, and take the ones too long to stay inline out."""
    limit = DEFAULT_MAX_INLINE_SERIES_LENGTH if max_inline_length is None else max_inline_length
    document = deepcopy(network)
    rows: list[Row] = []
    carried: list[SeriesIdentity] = []
    for parameter in document.get(_PARAMETERS, []):
        _split_one_parameter(parameter, rows, carried, limit)
    return SplitDocument(document, rows, carried=carried)


def _split_one_parameter(
    parameter: dict[str, Any],
    rows: list[Row],
    carried: list[SeriesIdentity],
    max_inline_length: int,
) -> None:
    if parameter.get(_FORM) == _PARQUET:
        # A stored document holds none of this series' numbers, so counting what is here
        # would find nothing and retag it inline. Its numbers live in the version this
        # document came from, and the new version copies them across.
        carried.append(_build_identity(parameter))
        return
    values = parameter.get(_VALUES) or []
    if not _is_a_series(parameter) or len(values) <= max_inline_length:
        parameter[_FORM] = _INLINE
        return
    parameter[_FORM] = _PARQUET
    parameter[_LENGTH] = len(values)
    rows.extend(_build_rows(parameter, values))
    del parameter[_VALUES]


_CONSTANT = "constant"
_CURVE = "curve"


def _is_a_series(parameter: dict[str, Any]) -> bool:
    """A constant is one number whatever its length says, so the limit never applies.

    A curve is excluded for a different reason. The parquet table is indexed by
    timestep, so a curve's values written there are indistinguishable from a
    per-timestep series of the same attribute, and its x coordinates have no
    column at all. A curve stays in the document however long it is.

    Absence means series: ``Parameter`` omits ``value_kind`` from the wire when it is
    the default, so comparing against "series" matches nothing a real network produces.
    """
    return parameter.get("value_kind", "") not in (_CONSTANT, _CURVE)


def _build_rows(parameter: dict[str, Any], values: Sequence[Any]) -> Iterable[Row]:
    identity = _build_identity(parameter)
    return ((*identity, index, float(value)) for index, value in enumerate(values))


def _build_identity(parameter: dict[str, Any]) -> SeriesIdentity:
    return (
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter["attribute"]),
    )


def holds_a_partition(document: dict[str, Any]) -> bool:
    return any(
        parameter.get(_FORM) == _PARQUET for parameter in document.get(_PARAMETERS, []) or []
    )


class MisindexedSeriesError(ValueError):
    """A handover series whose timestep indexes are not ``0`` to ``count - 1`` once each.

    ``read_lengths`` counts the rows and ``read_values`` drops the index and orders by it, so a
    gap or a duplicate would answer a dense series whose values sit at the wrong
    timesteps. Its own type so an adapter can report the handover as corrupt.
    """

    def __init__(
        self, identity: SeriesIdentity, rows: int, distinct: int, lowest: int, highest: int
    ) -> None:
        component_type, component_name, attribute = identity
        super().__init__(
            f"series {attribute!r} of {component_type} {component_name!r} holds {rows} "
            f"row(s) over {distinct} distinct timestep index(es), running {lowest} to "
            f"{highest}; a handover series must hold 0 to {rows - 1} once each"
        )
        self.identity = identity


class IncompleteSeriesError(ValueError):
    """A parquet series whose partitions hold a different count than the document says.

    Its own type so an adapter can report the record as corrupt: reading it short would
    answer a half-written save with numbers that are not the ones the version stored.
    """

    def __init__(self, identity: SeriesIdentity, expected: int, found: int) -> None:
        component_type, component_name, attribute = identity
        super().__init__(
            f"series {attribute!r} of {component_type} {component_name!r} stored "
            f"{expected} value(s); the partitions hold {found}"
        )
        self.identity = identity


def build_restored_document(document: dict[str, Any], rows: Iterable[Row]) -> dict[str, Any]:
    """Put the numbers back. A parameter with no form tag is inline: every series
    stored before the tag existed has none, and that is all a missing one can mean."""
    restored = deepcopy(document)
    by_identity = _build_values_by_identity(rows)
    for parameter in restored.get(_PARAMETERS, []):
        if parameter.pop(_FORM, _INLINE) != _PARQUET:
            continue
        parameter[_VALUES] = _build_restored_values(parameter, by_identity)
    return restored


def _build_restored_values(
    parameter: dict[str, Any], by_identity: dict[SeriesIdentity, list[float]]
) -> list[float]:
    identity = _build_identity(parameter)
    values = by_identity.get(identity, [])
    expected = parameter.pop(_LENGTH, len(values))
    if len(values) != expected:
        raise IncompleteSeriesError(identity, expected, len(values))
    return values


def _build_values_by_identity(rows: Iterable[Row]) -> dict[SeriesIdentity, list[float]]:
    held: dict[SeriesIdentity, list[tuple[int, float]]] = {}
    for component_type, component_name, attribute, index, value in rows:
        identity = (component_type, component_name, attribute)
        held.setdefault(identity, []).append((index, value))
    return {identity: [value for _, value in sorted(indexed)] for identity, indexed in held.items()}


@dataclass(frozen=True)
class StoredSeries:
    """One version's long series as parquet: a directory partitioned by component type
    and attribute.

    Each version holds its own partitions. Two writes of the same rows do not give the
    same bytes, because DuckDB's parquet writer is not deterministic once it writes in
    parallel, so nothing may assume a partition is shared with the version before it.
    """

    location: Path
    limits: DuckdbLimits

    def write(
        self,
        rows: Sequence[Row],
        handover: HandoverSelection | None = None,
        carried: CarriedSelection | None = None,
    ) -> None:
        """Replace whatever the location held with ``rows``, the handover series named by
        ``handover``, and the series named by ``carried``.

        A version's partitions are written together, so a stale one left behind would be
        read as part of this version. Neither the handover's numbers nor the carried ones
        become a Python object: each goes from its parquet to this version's in the one
        statement below.
        """
        self.discard()
        if not rows and not _list_identities(handover) and not _list_identities(carried):
            return
        source_of = handover.handover if handover is not None else None
        with _open_connection(self.limits, source_of) as connection:
            self._create_rows_table(connection, rows)
            connection.execute(
                f"COPY ({_build_source_query(connection, handover, carried)}) "
                f"TO {_encode_sql_literal(self.location.as_posix())} "
                f"(FORMAT PARQUET, PARTITION_BY ({', '.join(_PARTITION_BY)}), "
                "OVERWRITE_OR_IGNORE)"
            )

    def _create_rows_table(
        self, connection: duckdb.DuckDBPyConnection, rows: Sequence[Row]
    ) -> None:
        connection.execute(f"CREATE TABLE series ({_build_column_declarations()})")
        if rows:
            connection.executemany(
                f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})",
                list(rows),
            )

    def read(self) -> Iterator[Row]:
        if not self.location.is_dir():
            return
        with _open_connection(self.limits) as connection:
            found = connection.execute(
                f"SELECT {', '.join(SERIES_COLUMNS)} FROM read_parquet(?, hive_partitioning=true)",
                [f"{self.location.as_posix()}/**/*.parquet"],
            )
            while chunk := found.fetchmany(_READ_CHUNK_ROWS):
                for component_type, name, attribute, index, value in chunk:
                    yield (
                        str(component_type),
                        str(name),
                        str(attribute),
                        int(index),
                        float(value),
                    )

    def list_files(self) -> list[Path]:
        """Every parquet file, in a fixed order, for an adapter that stores them one by
        one rather than as a directory."""
        if not self.location.is_dir():
            return []
        return sorted(self.location.rglob("*.parquet"))

    def build_relative_name(self, file: Path) -> str:
        return file.relative_to(self.location).as_posix()

    def build_path(self, relative: str) -> Path:
        return self.location / relative

    def discard(self) -> None:
        if self.location.exists():
            rmtree(self.location)


def _encode_sql_literal(value: object) -> str:
    """A single quote in a path would otherwise close the literal and leave the rest of
    the path as SQL."""
    return "'" + str(value).replace("'", "''") + "'"


def _build_column_declarations() -> str:
    return ", ".join(f"{name} {_COLUMN_TYPES[name]}" for name in SERIES_COLUMNS)


def _open_connection(
    limits: DuckdbLimits, handover: NetworkHandover | None = None
) -> duckdb.DuckDBPyConnection:
    """``handover`` registers the filesystem that resolves ``handover://series``, so a
    statement can name the handover's parquet without holding its key."""
    import duckdb

    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    for setting, value in limits.settings:
        connection.execute(f"SET {setting}={_encode_sql_literal(value)}")
    if handover is not None:
        connection.register_filesystem(HandoverFileSystem(handover))
    return connection


def _list_identities(
    selection: HandoverSelection | CarriedSelection | None,
) -> list[SeriesIdentity]:
    return list(selection.identities) if selection is not None else []


def _build_source_query(
    connection: duckdb.DuckDBPyConnection,
    handover: HandoverSelection | None,
    carried: CarriedSelection | None,
) -> str:
    parts = ["SELECT * FROM series"]
    if _list_identities(handover):
        assert handover is not None
        _create_wanted_table(connection, handover.identities, _FROM_THE_HANDOVER)
        parts.append(_build_handover_row_query(_FROM_THE_HANDOVER))
    if _list_identities(carried):
        assert carried is not None
        _create_wanted_table(connection, carried.identities, _FROM_THE_PARENT)
        parts.append(_build_parent_row_query(carried.dataset, _FROM_THE_PARENT))
    return " UNION ALL BY NAME ".join(parts)


def _create_wanted_table(
    connection: duckdb.DuckDBPyConnection, identities: Sequence[SeriesIdentity], table: str
) -> None:
    """One row per series, so a query selects series rather than rows: about 12,500 for
    a year of hourly results, which is small enough to hold."""
    columns = ", ".join(f"{name} VARCHAR" for name in _IDENTITY_COLUMNS)
    connection.execute(f"CREATE TABLE {table} ({columns})")
    connection.executemany(
        f"INSERT INTO {table} VALUES ({', '.join('?' * len(_IDENTITY_COLUMNS))})",
        [list(identity) for identity in identities],
    )


def _build_handover_row_query(table: str) -> str:
    return (
        f"SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({_encode_sql_literal(SERIES)}) "
        f"SEMI JOIN {table} USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


def _build_parent_row_query(dataset: StoredSeries, table: str) -> str:
    """``hive_partitioning`` because the component type and the attribute are in the
    directory names, not in the files."""
    partitions = _encode_sql_literal(f"{dataset.location.as_posix()}/**/*.parquet")
    return (
        f"SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({partitions}, hive_partitioning=true) "
        f"SEMI JOIN {table} USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


class SeriesLengths(Protocol):
    """What ``build_split_with_handover`` asks of a handover, which is less than
    ``HandoverReader`` offers. An implementer must answer the same lengths every call:
    the caller reads them once and tags the document from that answer."""

    @property
    def handover(self) -> NetworkHandover: ...

    @property
    def max_inline_length(self) -> int | None: ...

    def read_lengths(self) -> dict[SeriesIdentity, int]: ...

    def read_values(
        self, identities: Sequence[SeriesIdentity]
    ) -> dict[SeriesIdentity, list[float]]: ...


@dataclass(frozen=True)
class HandoverReader:
    """The parquet a handover holds, as the warehouse reads it: one object in the object
    store, read through the handover and never through a path."""

    handover: NetworkHandover
    limits: DuckdbLimits
    max_inline_length: int | None = None
    """Which of these series are short enough to go back in the document."""

    @classmethod
    def build_if_given(
        cls,
        handover: NetworkHandover | None,
        limits: DuckdbLimits,
        max_inline_length: int | None,
    ) -> HandoverReader | None:
        return None if handover is None else cls(handover, limits, max_inline_length)

    def read_lengths(self) -> dict[SeriesIdentity, int]:
        """Without reading one of the numbers."""
        with _open_connection(self.limits, self.handover) as connection:
            found = connection.execute(
                f"SELECT {', '.join(_IDENTITY_COLUMNS)}, count(*), "
                "count(DISTINCT timestep_index), min(timestep_index), max(timestep_index) "
                f"FROM read_parquet({_encode_sql_literal(SERIES)}) "
                "GROUP BY ALL"
            ).fetchall()
        return dict(_parse_series_length(row) for row in found)

    def read_values(
        self, identities: Sequence[SeriesIdentity]
    ) -> dict[SeriesIdentity, list[float]]:
        """The numbers of the series that go back into the document, in timestep order."""
        if not identities:
            return {}
        held: dict[SeriesIdentity, list[float]] = {}
        with _open_connection(self.limits, self.handover) as connection:
            _create_wanted_table(connection, identities, _FROM_THE_HANDOVER)
            found = connection.execute(
                f"{_build_handover_row_query(_FROM_THE_HANDOVER)} ORDER BY timestep_index"
            )
            while chunk := found.fetchmany(_READ_CHUNK_ROWS):
                for component_type, name, attribute, _, value in chunk:
                    identity = (str(component_type), str(name), str(attribute))
                    held.setdefault(identity, []).append(float(value))
        return held


def _parse_series_length(row: Sequence[Any]) -> tuple[SeriesIdentity, int]:
    component_type, component_name, attribute, rows, distinct, lowest, highest = row
    identity = (str(component_type), str(component_name), str(attribute))
    # The lowest index needs its own check: -1, 0, 2 holds three rows over three distinct
    # indexes whose highest is 2, and read_values would answer those values as 0, 1, 2.
    if int(distinct) != int(rows) or int(lowest) != 0 or int(highest) != int(rows) - 1:
        raise MisindexedSeriesError(identity, int(rows), int(distinct), int(lowest), int(highest))
    return identity, int(rows)


def build_split_with_handover(
    split: SplitDocument, handover: SeriesLengths | None
) -> SplitDocument:
    if handover is None:
        return split
    limit = (
        DEFAULT_MAX_INLINE_SERIES_LENGTH
        if handover.max_inline_length is None
        else handover.max_inline_length
    )
    lengths = _build_lengths_of_held_components(split.document, handover.read_lengths())
    document = _build_document_without_supplied(split.document, set(lengths))
    claimed = [identity for identity, length in lengths.items() if length > limit]
    inline = handover.read_values(sorted(set(lengths) - set(claimed)))
    parameters = document.setdefault(_PARAMETERS, [])
    for identity, length in lengths.items():
        parameters.append(_build_handover_parameter(identity, length, inline.get(identity)))
    return SplitDocument(
        document,
        _build_rows_without_supplied(split.rows, set(lengths)),
        HandoverSelection(handover.handover, claimed),
        [identity for identity in split.carried if identity not in lengths],
    )


def _build_rows_without_supplied(rows: list[Row], supplied: set[SeriesIdentity]) -> list[Row]:
    """The rows of every series the handover does not replace.

    ``build_split_document`` has already taken each over-limit inline series out of the
    document and into ``rows``, so leaving one here writes both its old numbers and the
    handover's into one parquet, under a document declaring a single length.
    """
    return [row for row in rows if _build_identity_from_row(row) not in supplied]


def _build_identity_from_row(row: Row) -> SeriesIdentity:
    component_type, component_name, attribute, _, _ = row
    return (component_type, component_name, attribute)


def _build_lengths_of_held_components(
    document: dict[str, Any], lengths: dict[SeriesIdentity, int]
) -> dict[SeriesIdentity, int]:
    """The series of the components this document holds, and no others.

    A series naming a component the network has not got saves and then fails to load, so
    every later read of that network answers a refusal. The solver contract already says
    that a solver reports only what the framework declares, and this is what keeps a
    solver that breaks it from writing a version nobody can read.
    """
    held = list_component_keys(document)
    return {
        identity: length
        for identity, length in lengths.items()
        if (identity[0], identity[1]) in held
    }


def _build_document_without_supplied(
    document: dict[str, Any], supplied: set[SeriesIdentity]
) -> dict[str, Any]:
    """The handover's numbers replace whatever the parent held under the same name.

    Left in place the document would hold two parameters of one identity, which saves and
    then fails to load, and the new version would hold both sets of numbers.
    """
    copied = deepcopy(document)
    copied[_PARAMETERS] = [
        parameter
        for parameter in copied.get(_PARAMETERS, []) or []
        if _build_identity(parameter) not in supplied
    ]
    return copied


def _build_handover_parameter(
    identity: SeriesIdentity, length: int, values: list[float] | None
) -> dict[str, Any]:
    component_type, component_name, attribute = identity
    parameter: dict[str, Any] = {
        "component_type": component_type,
        "component_name": component_name,
        "attribute": attribute,
    }
    if values is None:
        parameter[_FORM] = _PARQUET
        parameter[_LENGTH] = length
    else:
        parameter[_FORM] = _INLINE
        parameter[_VALUES] = values
    return parameter
