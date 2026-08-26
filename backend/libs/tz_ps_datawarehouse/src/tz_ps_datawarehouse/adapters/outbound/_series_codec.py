"""Where a series' numbers physically sit, and how a stored document says which.

A number and a short series stay in the network JSON, which is what keeps a version
history readable and diffable. A long series goes to parquet, which is what keeps the
JSON from carrying a year of hourly values per component.

The rule lives here rather than in the model: nothing above a storage adapter learns
which form was used, and changing the threshold changes no caller.

Storage-neutral on purpose. This produces the document and the rows; a ``SeriesDataset``
puts the rows on disk, and each adapter decides where that disk is.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Sequence
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from shutil import rmtree
from typing import TYPE_CHECKING, Any

from tz_ps_models import SERIES_COLUMNS

from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.series_placement import HeldSeries, LengthThreshold, SeriesPlacement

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
    """Where a solve wrote its bulk series, and which of them this version keeps there.

    The rest were short enough to go back in the document, so copying them here as well
    would put one value in two places.
    """

    location: Path
    identities: list[SeriesIdentity]


@dataclass(frozen=True)
class SplitDocument:
    document: dict[str, Any]
    """The network as stored: every series tagged with the form it took."""

    rows: list[Row]
    """One row per single number, for every series that left the document."""

    handover: HandoverSelection | None = None
    """What a solve wrote, which the version copies from parquet to parquet."""


def split_long_series(
    network: dict[str, Any], placement: SeriesPlacement | None = None
) -> SplitDocument:
    """Tag every series with its form, and take the ones ``placement`` claims out.

    Defaults to ``LengthThreshold()``, so a caller with no opinion keeps the behaviour
    the warehouse shipped with.
    """
    deciding = placement or LengthThreshold()
    document = deepcopy(network)
    rows: list[Row] = []
    for parameter in document.get(_PARAMETERS, []):
        _split_one(parameter, rows, deciding, network)
    return SplitDocument(document, rows)


def _split_one(
    parameter: dict[str, Any],
    rows: list[Row],
    placement: SeriesPlacement,
    network: dict[str, Any],
) -> None:
    values = parameter.get(_VALUES) or []
    if not _is_a_series(parameter) or not placement.belongs_in_parquet(
        _held(parameter, values), network
    ):
        parameter[_FORM] = _INLINE
        return
    parameter[_FORM] = _PARQUET
    parameter[_LENGTH] = len(values)
    rows.extend(_rows_of(parameter, values))
    del parameter[_VALUES]


_CONSTANT = "constant"


def _is_a_series(parameter: dict[str, Any]) -> bool:
    """A constant is one number whatever its length says, so no placement is asked.

    Absence means series: ``Parameter`` omits ``value_kind`` from the wire when it is
    the default, so comparing against "series" matches nothing a real network produces.
    """
    return bool(parameter.get("value_kind", "") != _CONSTANT)


def _held(parameter: dict[str, Any], values: Sequence[Any]) -> HeldSeries:
    return HeldSeries(
        attribute=str(parameter["attribute"]),
        component_type=str(parameter.get("component_type", "")),
        component_name=str(parameter.get("component_name", "")),
        length=len(values),
        values=values,
    )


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


def restore_long_series(document: dict[str, Any], rows: Iterable[Row]) -> dict[str, Any]:
    """Put the numbers back. A parameter with no form tag is inline: every series
    stored before the tag existed has none, and that is all a missing one can mean."""
    restored = deepcopy(document)
    by_identity = _values_by_identity(rows)
    for parameter in restored.get(_PARAMETERS, []):
        if parameter.pop(_FORM, _INLINE) != _PARQUET:
            continue
        parameter.pop(_LENGTH, None)
        parameter[_VALUES] = by_identity.get(_identity_of(parameter), [])
    return restored


def _values_by_identity(rows: Iterable[Row]) -> dict[tuple[str, str, str, str], list[float]]:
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
                f"COPY ({source}) TO '{self.location.as_posix()}' "
                f"(FORMAT PARQUET, PARTITION_BY ({', '.join(_PARTITION_BY)}), "
                "OVERWRITE_OR_IGNORE)"
            )

    def read(self) -> Iterator[Row]:
        """Nothing at all for a version whose series are all inline, which is every
        version written before parquet, and most since."""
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


def _column_declarations() -> str:
    return ", ".join(f"{name} {_COLUMN_TYPES[name]}" for name in SERIES_COLUMNS)


def _connected(limits: DuckdbLimits) -> duckdb.DuckDBPyConnection:
    import duckdb

    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    for setting, value in limits.settings():
        connection.execute(f"SET {setting}='{value}'")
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
        f"SELECT {', '.join(SERIES_COLUMNS)} FROM read_parquet('{location.as_posix()}/*.parquet') "
        f"SEMI JOIN wanted USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


@dataclass(frozen=True)
class SolvedHandover:
    """The parquet a solve wrote, as the warehouse reads it.

    Parquet is the contract, a writer is not: this reads the directory and never asks
    which tool wrote it.
    """

    location: Path
    limits: DuckdbLimits
    placement: SeriesPlacement | None = None
    """Which of these series are short enough to go back in the document."""

    def lengths(self) -> dict[SeriesIdentity, int]:
        """How many numbers each series holds, without reading one of them."""
        with _connected(self.limits) as connection:
            found = connection.execute(
                f"SELECT {', '.join(_IDENTITY_COLUMNS)}, count(*) "
                f"FROM read_parquet('{self.location.as_posix()}/*.parquet') GROUP BY ALL"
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

    The tags come from the handover itself rather than from a manifest a solver builds,
    so a solver states its results once, as parquet. A solver that wrote none hands over
    nothing and the document is unchanged.
    """
    if handover is None:
        return split
    deciding = handover.placement or LengthThreshold()
    document = deepcopy(split.document)
    lengths = handover.lengths()
    claimed = [
        identity
        for identity, length in lengths.items()
        if deciding.belongs_in_parquet(_held_solved(identity, length), document)
    ]
    stays_here = set(lengths) - set(claimed)
    inline = handover.values_of(sorted(stays_here))
    parameters = document.setdefault(_PARAMETERS, [])
    for identity, length in lengths.items():
        parameters.append(_solved_parameter(identity, length, inline.get(identity)))
    return SplitDocument(document, split.rows, HandoverSelection(handover.location, claimed))


def _held_solved(identity: SeriesIdentity, length: int) -> HeldSeries:
    component_type, component_name, attribute, _ = identity
    return HeldSeries(
        attribute=attribute,
        component_type=component_type,
        component_name=component_name,
        length=length,
    )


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
