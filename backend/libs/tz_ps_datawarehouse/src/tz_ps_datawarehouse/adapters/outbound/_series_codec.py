"""Where a series' numbers physically sit, and how a stored document says which.

A number and a short series stay in the network JSON, which is what keeps a version
history readable and diffable. A long series goes to parquet, which is what keeps the
JSON from carrying a year of hourly values per component.

The rule lives here rather than in the model: nothing above a storage adapter learns
which form was used, and changing the threshold changes no caller.

Storage-neutral on purpose. This produces the document and the partition bytes; each
adapter persists them its own way, as a file tree or as blobs in a commit.
"""

from __future__ import annotations

import tempfile
from collections.abc import Iterable, Sequence
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tz_ps_datawarehouse.series_placement import HeldSeries, LengthThreshold, SeriesPlacement

_INLINE = "inline"
_PARQUET = "parquet"

_FORM = "form"
_LENGTH = "length"
_VALUES = "values"
_PARAMETERS = "parameters"

_COLUMNS = (
    "component_type VARCHAR",
    "component_name VARCHAR",
    "attribute VARCHAR",
    "coordinates VARCHAR",
    "timestep_index INTEGER",
    "value DOUBLE",
)

_PARTITION_BY = ("component_type", "attribute")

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
    return SplitDocument(document, sorted(rows, key=_row_order))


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


def _row_order(row: Row) -> tuple[str, str, str, str, int]:
    """Attribute first, so a partition's rows are in one order however the document
    listed them - which is what makes two writes of the same data the same bytes."""
    component_type, component_name, attribute, coordinates, index, _ = row
    return (attribute, component_type, component_name, coordinates, index)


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


def encode_partitions(rows: Sequence[Row]) -> dict[str, bytes]:
    """Each partition's parquet bytes, keyed by its path inside the version's series
    directory. Two calls with the same rows give the same bytes, which is what lets a
    version share an unchanged partition with the one before it."""
    if not rows:
        return {}
    with tempfile.TemporaryDirectory() as scratch:
        written = Path(scratch) / "series"
        _write_dataset(rows, written)
        return {
            str(each.relative_to(written).as_posix()): each.read_bytes()
            for each in sorted(written.rglob("*.parquet"))
        }


def _write_dataset(rows: Sequence[Row], destination: Path) -> None:
    import duckdb

    connection = duckdb.connect()
    try:
        connection.execute(f"CREATE TABLE series ({', '.join(_COLUMNS)})")
        connection.executemany(
            f"INSERT INTO series VALUES ({', '.join('?' * len(_COLUMNS))})", list(rows)
        )
        connection.execute(
            f"COPY (SELECT * FROM series ORDER BY {', '.join(_order_columns())}) "
            f"TO '{destination.as_posix()}' "
            f"(FORMAT PARQUET, PARTITION_BY ({', '.join(_PARTITION_BY)}), OVERWRITE_OR_IGNORE)"
        )
    finally:
        connection.close()


def _order_columns() -> tuple[str, ...]:
    return ("attribute", "component_type", "component_name", "coordinates", "timestep_index")


def decode_partitions(partitions: dict[str, bytes]) -> list[Row]:
    """The rows a version's partitions hold, whatever order they are given in."""
    if not partitions:
        return []
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch) / "series"
        for relative, payload in partitions.items():
            written = root / relative
            written.parent.mkdir(parents=True, exist_ok=True)
            written.write_bytes(payload)
        return _read_dataset(root)


def _read_dataset(root: Path) -> list[Row]:
    import duckdb

    connection = duckdb.connect()
    try:
        found = connection.execute(
            "SELECT component_type, component_name, attribute, coordinates, "
            "timestep_index, value FROM read_parquet(?, hive_partitioning=true)",
            [f"{root.as_posix()}/**/*.parquet"],
        ).fetchall()
    finally:
        connection.close()
    return [
        (str(a), str(b), str(c), str(d), int(index), float(value))
        for a, b, c, d, index, value in found
    ]
