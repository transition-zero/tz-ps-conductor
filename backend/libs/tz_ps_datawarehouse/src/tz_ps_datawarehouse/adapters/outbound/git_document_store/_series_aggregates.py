"""Each aggregate of one stored version's input series, worked out where the values sit."""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from tz_ps_models import FloatArray, SeriesAggregate, SeriesIdentity
from tz_ps_models.float_array import build_float_array

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._series_arrays import (
    _IS_HELD,
    MisindexedSeries,
    MisindexedSeriesError,
    find_misindexed_series,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeriesError,
    StoredSeries,
    _create_wanted_table,
    _encode_file_list,
    _open_connection,
    build_parameter_identity,
    is_a_series,
    is_held_apart,
    read_series_length,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.warehouse import as_finite_aggregate

if TYPE_CHECKING:
    import duckdb

logger = logging.getLogger(__name__)

AggregatesBySeries = dict[SeriesIdentity, dict[SeriesAggregate, float | None]]

_PARAMETERS = "parameters"

_WANTED = "wanted_series"

_LENGTH_COLUMN = "length"

_DISTINCT_COLUMN = "distinct_timesteps"

_IDENTITY_COLUMNS = SeriesIdentity._fields

_IS_SOUND = "min(timestep_index) = 0 AND max(timestep_index) = count(*) - 1"
"""``find_misindexed_series`` as SQL. Change the two together."""

_CHECKS = ("count(*)", "min(timestep_index)", "max(timestep_index)")
"""The row count and the index bounds, which say whether the partitions hold the series
the document describes. They come after the aggregates, so a reader of a row indexes the
aggregates from the front and the checks from the back."""

_CHECK_COLUMNS = ", ".join(_CHECKS)

_SQL_BY_AGGREGATE = {
    SeriesAggregate.MEAN: "avg(value)",
    SeriesAggregate.MIN: "min(value)",
    SeriesAggregate.MAX: "max(value)",
}
"""DuckDB holds a NaN to be larger than every other value, so the minimum of a series
holding one is its smallest number, and the maximum is the NaN."""


@dataclass(frozen=True)
class StoredAggregates:
    """What the file the write stored answers, and how long the document says each series
    held apart is. A caller reads the file once and uses this for both questions it asks
    of it: which series to extract, and which series it need not aggregate again."""

    answered: AggregatesBySeries
    lengths: Mapping[SeriesIdentity, int]

    @classmethod
    def read(
        cls,
        selected: dict[str, Any],
        aggregates_file: Path | None,
        aggregates: Sequence[SeriesAggregate],
        limits: DuckdbLimits,
    ) -> StoredAggregates:
        lengths = build_parquet_lengths(selected)
        return cls(read_stored_aggregates(aggregates_file, lengths, aggregates, limits), lengths)

    def build_lengths_still_to_read(self) -> dict[SeriesIdentity, int]:
        return {
            identity: length
            for identity, length in self.lengths.items()
            if identity not in self.answered
        }


def read_selected_aggregates(
    selected: dict[str, Any],
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
    stored_aggregates: StoredAggregates | None = None,
) -> AggregatesBySeries:
    """``selected`` is what ``build_selected_inputs`` answers for the stored document,
    ``stored`` the parquet that same version owns, and ``stored_aggregates`` what the write
    that produced those partitions kept (#2801, decision 32), already read.

    A series the document holds inline is aggregated from the numbers already in it. One
    held apart is answered from ``stored_aggregates`` where the write kept it, and by
    DuckDB over the stored parquet where it did not, which makes a Python object of
    neither a stored number nor a copy of it.
    """
    if not aggregates:
        return {}
    if stored_aggregates is None:
        stored_aggregates = StoredAggregates({}, build_parquet_lengths(selected))
    found = _read_inline_aggregates(selected, aggregates)
    found.update(stored_aggregates.answered)
    missing = stored_aggregates.build_lengths_still_to_read()
    if missing:
        found.update(_read_parquet_aggregates(missing, stored, aggregates, limits))
    return found


def write_stored_aggregates(
    partitions: StoredSeries, destination: Path, limits: DuckdbLimits
) -> bool:
    """Every aggregate of each series in ``partitions``, written to ``destination`` as one
    small parquet: a row of the identity, each aggregate, the length and how many distinct
    timestep indexes the series holds.

    False where the version holds no partition, and nothing is written. The write that
    produced the partitions runs this, so the file and the partitions are one version's
    (#2801, decision 32), and the aggregates read answers 3,000 rows rather than scanning
    26 million values.

    The write is best effort. It groups every value of the version, so a large one can
    outgrow the memory limit, and no reader needs the file: a version without it reads
    its partitions, as every version did before decision 32. A failure therefore logs,
    discards what the statement left behind, and answers False, so the save goes on.
    """
    if not partitions.list_files():
        return False
    # duckdb is imported here, never at module level: building a warehouse must load no
    # driver, which `libs/tz_ps_datawarehouse/tests/test_import_isolation.py` holds.
    import duckdb
    from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS

    files = _encode_file_list(partitions.list_files())
    try:
        with _open_connection(limits) as connection:
            highest = _read_highest_index(connection, files)
            connection.execute(
                f"COPY ({_build_stored_aggregates_query(files, highest)}) "
                f"TO {encode_sql_literal(destination.as_posix())} ({PARQUET_COPY_OPTIONS})"
            )
    except (duckdb.Error, OSError) as unwritable:
        logger.warning("the series aggregates of this version are not written: %s", unwritable)
        # A failed removal must not refuse the save either: the file the statement left
        # behind is read as nothing stored.
        with suppress(OSError):
            destination.unlink(missing_ok=True)
        return False
    return destination.is_file()


def write_proven_aggregates(
    partitions: StoredSeries, destination: Path, limits: DuckdbLimits
) -> None:
    """Writes ``destination`` again where an earlier release wrote it without the distinct
    count, or wrote none. The new file replaces the old one in one rename, because a reader
    of the mirror takes no lock."""
    if holds_distinct_counts(destination, limits):
        return
    written = destination.with_name(f".{destination.name}.partial")
    if write_stored_aggregates(partitions, written, limits):
        written.replace(destination)


def holds_distinct_counts(aggregates_file: Path, limits: DuckdbLimits) -> bool:
    import duckdb

    if not aggregates_file.is_file():
        return False
    try:
        with _open_connection(limits) as connection:
            found = connection.execute(
                "SELECT count(*) FROM parquet_schema("
                f"{encode_sql_literal(aggregates_file.as_posix())}) "
                f"WHERE name = {encode_sql_literal(_DISTINCT_COLUMN)}"
            ).fetchone()
    except duckdb.Error:
        return False
    return found is not None and int(found[0]) > 0


def read_stored_aggregates(
    aggregates_file: Path | None,
    lengths: Mapping[SeriesIdentity, int],
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    """Each series of ``lengths`` the stored file answers, and nothing for one it does not.

    A row whose length is not the length the document names is left out, so a file written
    for other partitions than these answers nothing rather than a wrong number.
    """
    # duckdb is imported here, never at module level: building a warehouse must load no
    # driver, which `libs/tz_ps_datawarehouse/tests/test_import_isolation.py` holds.
    import duckdb

    if aggregates_file is None or not lengths or not aggregates or not aggregates_file.is_file():
        return {}
    with _open_connection(limits) as connection:
        _create_wanted_table(connection, list(lengths), _WANTED)
        try:
            found = connection.execute(
                _build_read_stored_query(aggregates_file, aggregates)
            ).fetchall()
        except (duckdb.BinderException, duckdb.Error) as unreadable:
            # A file an earlier release wrote holds no column for an aggregate added since,
            # and a damaged one cannot be read at all. Either way the partitions still hold
            # the numbers, so this read answers nothing rather than refusing the version.
            logger.warning(
                "the stored aggregates of %s are unreadable: %s", aggregates_file, unreadable
            )
            return {}
    answered = _parse_aggregate_rows(found, aggregates)
    stored_lengths = {
        SeriesIdentity(str(row[0]), str(row[1]), str(row[2])): int(row[-1]) for row in found
    }
    return {
        identity: values
        for identity, values in answered.items()
        if stored_lengths.get(identity) == lengths.get(identity)
    }


def read_proven_series(
    connection: duckdb.DuckDBPyConnection,
    aggregates_file: Path | None,
    lengths: Mapping[SeriesIdentity, int],
) -> frozenset[SeriesIdentity]:
    """Each series of ``lengths`` whose stored row holds the length the document names and
    as many distinct timestep indexes, so it holds ``0`` to ``length - 1`` once each.

    A file written before the distinct count was stored proves nothing.
    """
    import duckdb

    if aggregates_file is None or not lengths or not aggregates_file.is_file():
        return frozenset()
    try:
        found = connection.execute(_build_read_proven_query(aggregates_file)).fetchall()
    except duckdb.Error as unreadable:
        logger.debug("the stored aggregates of %s prove no series: %s", aggregates_file, unreadable)
        return frozenset()
    proven = {SeriesIdentity(str(row[0]), str(row[1]), str(row[2])): int(row[3]) for row in found}
    return frozenset(
        identity for identity, length in lengths.items() if proven.get(identity) == length
    )


def _build_read_proven_query(aggregates_file: Path) -> str:
    identity = ", ".join(_IDENTITY_COLUMNS)
    return (
        f"SELECT {identity}, {_LENGTH_COLUMN} "
        f"FROM read_parquet({encode_sql_literal(aggregates_file.as_posix())}, "
        "hive_partitioning=false) "
        f"WHERE {_DISTINCT_COLUMN} = {_LENGTH_COLUMN}"
    )


def _read_highest_index(connection: duckdb.DuckDBPyConnection, files: str) -> int:
    """``bitstring_agg`` takes its bounds as constants, so they are read first. Every row
    counts, held or not, so the scan reads the index column alone."""
    (highest,) = connection.execute(
        f"SELECT coalesce(max(timestep_index), 0) FROM read_parquet({files}, "
        "hive_partitioning=true)"
    ).fetchone() or (0,)
    return max(int(highest), 0)


def _build_stored_aggregates_query(files: str, highest: int) -> str:
    """Every series the partitions hold whose indexes pass ``find_misindexed_series``, so
    a series damaged before this write stores no row and a reader of it falls back to the
    live query that refuses it. That test lets ``0, 1, 1, 3`` through, so each row also
    counts its distinct indexes in a bitstring, which ``count(DISTINCT ...)`` would hold one
    entry per value for.

    The file's bytes are not reproducible: DuckDB merges its parallel partial aggregates
    in a free order, and adding floats in another order answers another number in the last
    bits. Nothing may hold two writes of one network to the same blob.
    """
    columns = ", ".join(
        f"{_SQL_BY_AGGREGATE[aggregate]} AS {aggregate.value}" for aggregate in SeriesAggregate
    )
    identity = ", ".join(_IDENTITY_COLUMNS)
    distinct = (
        f"coalesce(bit_count(bitstring_agg(timestep_index, 0, {highest}) "
        f"FILTER (WHERE timestep_index BETWEEN 0 AND {highest})), 0)"
    )
    return (
        f"SELECT {identity}, {columns}, count(*) AS {_LENGTH_COLUMN}, "
        f"{distinct} AS {_DISTINCT_COLUMN} "
        f"FROM read_parquet({files}, hive_partitioning=true) "
        f"WHERE {_IS_HELD} "
        "GROUP BY ALL "
        f"HAVING {_IS_SOUND}"
    )


def _build_read_stored_query(aggregates_file: Path, aggregates: Sequence[SeriesAggregate]) -> str:
    """The aggregates asked for, then the stored length, so a reader indexes the aggregates
    from the front and the length from the back, as the live query's checks are read."""
    columns = ", ".join(aggregate.value for aggregate in aggregates)
    identity = ", ".join(_IDENTITY_COLUMNS)
    return (
        f"SELECT {identity}, {columns}, {_LENGTH_COLUMN} "
        f"FROM read_parquet({encode_sql_literal(aggregates_file.as_posix())}, "
        "hive_partitioning=false) "
        f"SEMI JOIN {_WANTED} USING ({identity})"
    )


def _read_inline_aggregates(
    selected: dict[str, Any], aggregates: Sequence[SeriesAggregate]
) -> AggregatesBySeries:
    return {
        build_parameter_identity(parameter): _build_aggregates(
            build_float_array(parameter.get("values") or ()), aggregates
        )
        for parameter in _list_inline_series(selected)
    }


def _list_inline_series(selected: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        parameter
        for parameter in selected.get(_PARAMETERS) or []
        if is_a_series(parameter) and not is_held_apart(parameter) and read_series_length(parameter)
    ]


def _build_aggregates(
    values: FloatArray, aggregates: Sequence[SeriesAggregate]
) -> dict[SeriesAggregate, float | None]:
    return {aggregate: _CALCULATE[aggregate](values) for aggregate in aggregates}


def _calculate_mean(values: FloatArray) -> float | None:
    return as_finite_aggregate(float(np.mean(values)))


def _calculate_minimum(values: FloatArray) -> float | None:
    """A NaN is the minimum only where every value is one, as it is to DuckDB."""
    if bool(np.isnan(values).all()):
        return None
    return as_finite_aggregate(float(np.nanmin(values)))


def _calculate_maximum(values: FloatArray) -> float | None:
    return as_finite_aggregate(float(np.max(values)))


_CALCULATE = {
    SeriesAggregate.MEAN: _calculate_mean,
    SeriesAggregate.MIN: _calculate_minimum,
    SeriesAggregate.MAX: _calculate_maximum,
}


def _read_parquet_aggregates(
    lengths: Mapping[SeriesIdentity, int],
    stored: StoredSeries,
    aggregates: Sequence[SeriesAggregate],
    limits: DuckdbLimits,
) -> AggregatesBySeries:
    if not lengths:
        return {}
    # A version whose partitions are gone still holds the series in its document, so the
    # validator sees no row for it and refuses, rather than leaving its aggregate out.
    found: Sequence[Sequence[Any]] = []
    files = stored.list_files_holding(lengths)
    if files:
        with _open_connection(limits) as connection:
            _create_wanted_table(connection, list(lengths), _WANTED)
            found = connection.execute(_build_aggregate_query(stored, aggregates, files)).fetchall()
    _validate_rows(found, lengths, aggregates)
    return _parse_aggregate_rows(found, aggregates)


def build_parquet_lengths(selected: dict[str, Any]) -> dict[SeriesIdentity, int]:
    """How many values the document says each series it sent to parquet holds, so the
    aggregate of a damaged partition is refused rather than answered."""
    return {
        build_parameter_identity(parameter): read_series_length(parameter)
        for parameter in selected.get(_PARAMETERS) or []
        if is_a_series(parameter) and is_held_apart(parameter)
    }


def _build_aggregate_query(
    stored: StoredSeries, aggregates: Sequence[SeriesAggregate], files: Sequence[Path]
) -> str:
    """One pass over the partitions holding the wanted series answers every aggregate
    asked for, and the row count and the index bounds that say whether those partitions
    are sound. ``files`` names them, because a directory can hold every partition of the
    version."""
    partitions = _encode_file_list(files)
    columns = ", ".join(_SQL_BY_AGGREGATE[aggregate] for aggregate in aggregates)
    identity = ", ".join(_IDENTITY_COLUMNS)
    return (
        f"SELECT {identity}, {columns}, {_CHECK_COLUMNS} "
        f"FROM read_parquet({partitions}, hive_partitioning=true) "
        f"SEMI JOIN {_WANTED} USING ({identity}) "
        f"WHERE {_IS_HELD} "
        "GROUP BY ALL"
    )


def _validate_rows(
    found: Sequence[Sequence[Any]],
    lengths: Mapping[SeriesIdentity, int],
    aggregates: Sequence[SeriesAggregate],
) -> None:
    """Raises MisindexedSeriesError for a series whose indexes are not ``0`` to
    ``count - 1`` once each, as a read of its values does, and IncompleteSeriesError where
    the partitions hold a different count than the document says. Each aggregate covers
    the series' whole length, so a damaged series has no aggregate to answer."""
    answered = {}
    misindexed: list[MisindexedSeries] = []
    for row in found:
        identity = SeriesIdentity(str(row[0]), str(row[1]), str(row[2]))
        length, lowest, highest = (int(number) for number in row[-len(_CHECKS) :])
        answered[identity] = length
        found_fault = find_misindexed_series(identity, length, lowest, highest)
        if found_fault is not None:
            misindexed.append(found_fault)
    if misindexed:
        raise MisindexedSeriesError(misindexed)
    for identity, expected in lengths.items():
        counted = answered.get(identity, 0)
        if counted != expected:
            raise IncompleteSeriesError(identity, expected, counted)


def _parse_aggregate_rows(
    found: Sequence[Sequence[Any]], aggregates: Sequence[SeriesAggregate]
) -> AggregatesBySeries:
    return {
        SeriesIdentity(str(row[0]), str(row[1]), str(row[2])): {
            aggregate: as_finite_aggregate(row[len(_IDENTITY_COLUMNS) + position])
            for position, aggregate in enumerate(aggregates)
        }
        for row in found
    }
