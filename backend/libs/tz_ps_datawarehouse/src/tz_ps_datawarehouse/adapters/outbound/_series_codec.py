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

_READ_CHUNK_ROWS = 100_000
"""Rows per fetch. Whole-result fetchall built about four times the memory of the
values it produced, and nothing needs the rows at once."""

Row = tuple[str, str, str, str, int, float]


@dataclass(frozen=True)
class SplitDocument:
    document: dict[str, Any]
    """The network as stored: every series tagged with the form it took."""

    rows: list[Row]
    """One row per single number, for every series that left the document."""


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

    def write(self, rows: Sequence[Row]) -> None:
        """Replace whatever the location held. A version's partitions are written
        together, so a stale one left behind would be read as part of this version."""
        self.remove()
        if not rows:
            return
        with self._connected() as connection:
            connection.execute(f"CREATE TABLE series ({self._column_declarations()})")
            connection.executemany(
                f"INSERT INTO series VALUES ({', '.join('?' * len(SERIES_COLUMNS))})", list(rows)
            )
            connection.execute(
                f"COPY (SELECT * FROM series) TO '{self.location.as_posix()}' "
                f"(FORMAT PARQUET, PARTITION_BY ({', '.join(_PARTITION_BY)}), "
                "OVERWRITE_OR_IGNORE)"
            )

    def read(self) -> Iterator[Row]:
        """Nothing at all for a version whose series are all inline, which is every
        version written before parquet, and most since."""
        if not self.location.is_dir():
            return
        with self._connected() as connection:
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

    def _column_declarations(self) -> str:
        return ", ".join(f"{name} {_COLUMN_TYPES[name]}" for name in SERIES_COLUMNS)

    def _connected(self) -> duckdb.DuckDBPyConnection:
        import duckdb

        self.limits.temp_directory.mkdir(parents=True, exist_ok=True)
        connection = duckdb.connect()
        for setting, value in self.limits.settings():
            connection.execute(f"SET {setting}='{value}'")
        return connection
