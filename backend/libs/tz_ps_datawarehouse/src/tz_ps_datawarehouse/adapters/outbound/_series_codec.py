"""Where a series' numbers physically sit, and how a stored document says which."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Sequence
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from shutil import rmtree
from typing import TYPE_CHECKING, Any

from tz_ps_models import SERIES_COLUMNS, SolvedSeriesSet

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
    "coordinates": "VARCHAR",
    "timestep_index": "INTEGER",
    "value": "DOUBLE",
}

_PARTITION_BY = ("component_type", "attribute")

_IDENTITY_COLUMNS = ("component_type", "component_name", "attribute", "coordinates")

_READ_CHUNK_ROWS = 100_000
"""Rows per fetch. Whole-result fetchall built about four times the memory of the
values it produced, and nothing needs the rows at once."""

Row = tuple[str, str, str, str, int, float]

SeriesIdentity = tuple[str, str, str, str]
"""Component type, component name, attribute and coordinates: what names one series."""


@dataclass(frozen=True)
class HandoverSelection:
    """Where a solve wrote its bulk series, and which of them this version keeps there."""

    location: Path
    identities: list[SeriesIdentity]


@dataclass(frozen=True)
class SplitDocument:
    document: dict[str, Any]
    """Every series tagged with the form it took."""

    rows: list[Row]
    """One row per single number, for every series that left the document."""

    handover: HandoverSelection | None = None
    """What a solve wrote, which the version copies from parquet to parquet."""


def split_long_series(
    network: dict[str, Any], max_inline_length: int | None = None
) -> SplitDocument:
    """Tag every series with its form, and take the ones too long to stay inline out."""
    limit = DEFAULT_MAX_INLINE_SERIES_LENGTH if max_inline_length is None else max_inline_length
    document = deepcopy(network)
    rows: list[Row] = []
    for parameter in document.get(_PARAMETERS, []):
        _split_one(parameter, rows, limit)
    return SplitDocument(document, rows)


def _split_one(parameter: dict[str, Any], rows: list[Row], max_inline_length: int) -> None:
    values = parameter.get(_VALUES) or []
    if not _is_a_series(parameter) or len(values) <= max_inline_length:
        parameter[_FORM] = _INLINE
        return
    parameter[_FORM] = _PARQUET
    parameter[_LENGTH] = len(values)
    rows.extend(_rows_of(parameter, values))
    del parameter[_VALUES]


_CONSTANT = "constant"


def _is_a_series(parameter: dict[str, Any]) -> bool:
    """A constant is one number whatever its length says, so the limit never applies.

    Absence means series: ``Parameter`` omits ``value_kind`` from the wire when it is
    the default, so comparing against "series" matches nothing a real network produces.
    """
    return bool(parameter.get("value_kind", "") != _CONSTANT)


def _rows_of(parameter: dict[str, Any], values: Sequence[Any]) -> Iterable[Row]:
    identity = _identity_of(parameter)
    return ((*identity, index, float(value)) for index, value in enumerate(values))


def _identity_of(parameter: dict[str, Any]) -> tuple[str, str, str, str]:
    return (
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter["attribute"]),
        _coordinates_key(parameter.get("coordinates") or []),
    )


def _coordinates_key(coordinates: Any) -> str:
    return ";".join(f"{name}={value}" for name, value in coordinates)


def _coordinates_of(key: str) -> list[list[str]]:
    """The inverse of ``_coordinates_key``, for a series that arrives as parquet rather
    than as a document. A name holding ";" or "=" does not survive the round trip."""
    pairs = []
    for pair in key.split(";"):
        name, _, value = pair.partition("=")
        pairs.append([name, value])
    return pairs


def holds_a_partition(document: dict[str, Any]) -> bool:
    """Whether anything in this document was written to parquet.

    A reader asks first so a version with no long series costs no lookup at all, which
    is most of them.
    """
    return any(
        parameter.get(_FORM) == _PARQUET for parameter in document.get(_PARAMETERS, []) or []
    )


class IncompleteSeriesError(ValueError):
    """A parquet series whose partitions hold a different count than the document says.

    Its own type so an adapter can report the record as corrupt: reading it short would
    answer a half-written save with numbers that are not the ones the version stored.
    """

    def __init__(self, identity: SeriesIdentity, expected: int, found: int) -> None:
        component_type, component_name, attribute, _ = identity
        super().__init__(
            f"series {attribute!r} of {component_type} {component_name!r} stored "
            f"{expected} value(s); the partitions hold {found}"
        )
        self.identity = identity


def restore_long_series(document: dict[str, Any], rows: Iterable[Row]) -> dict[str, Any]:
    """Put the numbers back. A parameter with no form tag is inline: every series
    stored before the tag existed has none, and that is all a missing one can mean."""
    restored = deepcopy(document)
    by_identity = _values_by_identity(rows)
    for parameter in restored.get(_PARAMETERS, []):
        if parameter.pop(_FORM, _INLINE) != _PARQUET:
            continue
        parameter[_VALUES] = _values_restored_to(parameter, by_identity)
    return restored


def _values_restored_to(
    parameter: dict[str, Any], by_identity: dict[SeriesIdentity, list[float]]
) -> list[float]:
    identity = _identity_of(parameter)
    values = by_identity.get(identity, [])
    expected = parameter.pop(_LENGTH, len(values))
    if len(values) != expected:
        raise IncompleteSeriesError(identity, expected, len(values))
    return values


def _values_by_identity(rows: Iterable[Row]) -> dict[SeriesIdentity, list[float]]:
    held: dict[tuple[str, str, str, str], list[tuple[int, float]]] = {}
    for component_type, component_name, attribute, coordinates, index, value in rows:
        identity = (component_type, component_name, attribute, coordinates)
        held.setdefault(identity, []).append((index, value))
    return {identity: [value for _, value in sorted(indexed)] for identity, indexed in held.items()}


@dataclass(frozen=True)
class SeriesDataset:
    """One version's long series as parquet: a directory partitioned by component type
    and attribute.

    Each version holds its own partitions. Two writes of the same rows do not give the
    same bytes, because DuckDB's parquet writer is not deterministic once it writes in
    parallel, so nothing may assume a partition is shared with the version before it.
    """

    location: Path
    limits: DuckdbLimits

    def write(self, rows: Sequence[Row], handover: HandoverSelection | None = None) -> None:
        """Replace whatever the location held with ``rows`` and the handover series
        named by ``handover``.

        A version's partitions are written together, so a stale one left behind would be
        read as part of this version. The handover's numbers go from its parquet to this
        version's in one statement, so none of them becomes a Python object.
        """
        self.remove()
        claimed = handover.identities if handover is not None else ()
        if not rows and not claimed:
            return
        with _connected(self.limits) as connection:
            connection.execute(f"CREATE TABLE series ({_column_declarations()})")
            if rows:
                connection.executemany(
                    f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})",
                    list(rows),
                )
            source = "SELECT * FROM series"
            if handover is not None and claimed:
                _declare_wanted(connection, claimed)
                source = f"{source} UNION ALL BY NAME {_wanted_rows_at(handover.location)}"
            connection.execute(
                f"COPY ({source}) TO {_sql_literal(self.location.as_posix())} "
                f"(FORMAT PARQUET, PARTITION_BY ({', '.join(_PARTITION_BY)}), "
                "OVERWRITE_OR_IGNORE)"
            )

    def read(self) -> Iterator[Row]:
        if not self.location.is_dir():
            return
        with _connected(self.limits) as connection:
            found = connection.execute(
                f"SELECT {', '.join(SERIES_COLUMNS)} FROM read_parquet(?, hive_partitioning=true)",
                [f"{self.location.as_posix()}/**/*.parquet"],
            )
            while chunk := found.fetchmany(_READ_CHUNK_ROWS):
                for component_type, name, attribute, coordinates, index, value in chunk:
                    yield (
                        str(component_type),
                        str(name),
                        str(attribute),
                        str(coordinates),
                        int(index),
                        float(value),
                    )

    def files(self) -> list[Path]:
        """Every parquet file, in a fixed order, for an adapter that stores them one by
        one rather than as a directory."""
        if not self.location.is_dir():
            return []
        return sorted(self.location.rglob("*.parquet"))

    def relative_name_of(self, file: Path) -> str:
        return file.relative_to(self.location).as_posix()

    def path_for(self, relative: str) -> Path:
        return self.location / relative

    def remove(self) -> None:
        if self.location.exists():
            rmtree(self.location)


def _sql_literal(value: object) -> str:
    """A single quote in a path would otherwise close the literal and leave the rest of
    the path as SQL."""
    return "'" + str(value).replace("'", "''") + "'"


def _column_declarations() -> str:
    return ", ".join(f"{name} {_COLUMN_TYPES[name]}" for name in SERIES_COLUMNS)


def _connected(limits: DuckdbLimits) -> duckdb.DuckDBPyConnection:
    import duckdb

    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    for setting, value in limits.settings():
        connection.execute(f"SET {setting}={_sql_literal(value)}")
    return connection


def _declare_wanted(
    connection: duckdb.DuckDBPyConnection, identities: Sequence[SeriesIdentity]
) -> None:
    """One row per series, so a query selects series rather than rows: about 12,500 for
    a year of hourly results, which is small enough to hold."""
    columns = ", ".join(f"{name} VARCHAR" for name in _IDENTITY_COLUMNS)
    connection.execute(f"CREATE TABLE wanted ({columns})")
    connection.executemany(
        f"INSERT INTO wanted VALUES ({', '.join('?' * len(_IDENTITY_COLUMNS))})",
        [list(identity) for identity in identities],
    )


def _wanted_rows_at(location: Path) -> str:
    return (
        f"SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({_sql_literal(f'{location.as_posix()}/*.parquet')}) "
        f"SEMI JOIN wanted USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


@dataclass(frozen=True)
class SolvedHandover:
    """The parquet a solve wrote, as the warehouse reads it."""

    location: Path
    limits: DuckdbLimits
    max_inline_length: int | None = None
    """Which of these series are short enough to go back in the document."""

    @classmethod
    def of(
        cls,
        series: SolvedSeriesSet | None,
        limits: DuckdbLimits,
        max_inline_length: int | None,
    ) -> SolvedHandover | None:
        """None for a solver that wrote no bulk series."""
        return None if series is None else cls(series.location, limits, max_inline_length)

    def lengths(self) -> dict[SeriesIdentity, int]:
        """Without reading one of the numbers."""
        with _connected(self.limits) as connection:
            found = connection.execute(
                f"SELECT {', '.join(_IDENTITY_COLUMNS)}, count(*) "
                f"FROM read_parquet({_sql_literal(f'{self.location.as_posix()}/*.parquet')}) "
                "GROUP BY ALL"
            ).fetchall()
        return {(str(a), str(b), str(c), str(d)): int(length) for a, b, c, d, length in found}

    def values_of(self, identities: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, list[float]]:
        """The numbers of the series that go back into the document, in timestep order."""
        if not identities:
            return {}
        held: dict[SeriesIdentity, list[float]] = {}
        with _connected(self.limits) as connection:
            _declare_wanted(connection, identities)
            found = connection.execute(f"{_wanted_rows_at(self.location)} ORDER BY timestep_index")
            while chunk := found.fetchmany(_READ_CHUNK_ROWS):
                for component_type, name, attribute, coordinates, _, value in chunk:
                    identity = (str(component_type), str(name), str(attribute), str(coordinates))
                    held.setdefault(identity, []).append(float(value))
        return held


def add_solved_series(split: SplitDocument, handover: SolvedHandover | None) -> SplitDocument:
    """Append what a solve wrote to the document, each series tagged with its form.

    The tags come from the handover itself rather than from a manifest a solver builds.
    A solver that wrote none hands over nothing and the document is unchanged.
    """
    if handover is None:
        return split
    limit = (
        DEFAULT_MAX_INLINE_SERIES_LENGTH
        if handover.max_inline_length is None
        else handover.max_inline_length
    )
    document = deepcopy(split.document)
    lengths = handover.lengths()
    claimed = [identity for identity, length in lengths.items() if length > limit]
    stays_here = set(lengths) - set(claimed)
    inline = handover.values_of(sorted(stays_here))
    parameters = document.setdefault(_PARAMETERS, [])
    for identity, length in lengths.items():
        parameters.append(_solved_parameter(identity, length, inline.get(identity)))
    return SplitDocument(document, split.rows, HandoverSelection(handover.location, claimed))


def _solved_parameter(
    identity: SeriesIdentity, length: int, values: list[float] | None
) -> dict[str, Any]:
    component_type, component_name, attribute, coordinates = identity
    parameter: dict[str, Any] = {
        "component_type": component_type,
        "component_name": component_name,
        "attribute": attribute,
    }
    if coordinates:
        parameter["coordinates"] = _coordinates_of(coordinates)
    if values is None:
        parameter[_FORM] = _PARQUET
        parameter[_LENGTH] = length
    else:
        parameter[_FORM] = _INLINE
        parameter[_VALUES] = values
    return parameter
