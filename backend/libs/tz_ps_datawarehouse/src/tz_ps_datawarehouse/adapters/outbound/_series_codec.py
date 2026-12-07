"""Where a series' numbers physically sit, and how a stored document says which."""

from __future__ import annotations

import sys
from collections.abc import Collection, Iterator, Mapping, Sequence
from collections.abc import Set as AbstractSet
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from functools import cached_property
from pathlib import Path, PurePosixPath
from shutil import copytree, rmtree
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any, Generic, NamedTuple, Protocol, TypeVar

try:
    import resource
except ImportError:  # Windows has no descriptor limit of this kind.
    resource = None  # type: ignore[assignment]
from urllib.parse import unquote

from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    SERIES_COLUMNS,
    WHOLE_AXIS,
    FloatArray,
    NetworkAwaitingSeries,
    NetworkModel,
    SeriesIdentity,
    SeriesSelection,
    TimestepWindow,
    ValueKind,
    list_component_keys,
)
from tz_ps_models.float_array import build_float_array, serialize_json_numbers
from tz_ps_models.snapshot_weightings import build_kept_snapshot_weightings
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse._sql import encode_sql_literal
from tz_ps_datawarehouse.adapters.outbound._series_arrays import (
    _IS_HELD,
    MisindexedSeries,
    MisindexedSeriesError,
    read_series_arrays,
)
from tz_ps_datawarehouse.adapters.outbound._series_files import (
    SERIES_GROUP_COLUMN,
    GroupPlan,
    build_group_file_name,
    list_group_files_holding,
)
from tz_ps_datawarehouse.adapters.outbound._series_view import (
    SERIES_VIEW,
    STORED_PARQUET_OPTIONS,
    create_series_view,
    write_partitions,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits

if TYPE_CHECKING:
    import duckdb

_INLINE = "inline"
_PARQUET = "parquet"

_FORM = "form"
_LENGTH = "length"
_VALUES = "values"
_COMPONENTS = "components"

_PARAMETERS = "parameters"

_PARTITION_BY = ("component_type", "attribute")

_DUCKDB_OPEN_FILES = 100
"""DuckDB's own default for ``partitioned_write_max_open_files``, which the limit never
goes below, so a save is never worse off than it was without one."""

_PARTITION_FLUSH_ROWS = 122_880
"""DuckDB's own parquet row group size. The default, 524,288 rows, holds four times as many
rows of each partition in each thread before it writes them."""


_IDENTITY_COLUMNS = ("component_type", "component_name", "attribute")

_SPLIT_KEYS = (_VALUES, _FORM, _LENGTH)
"""The keys that say where a series' values are, which the split writes again."""

_WANTED_FROM_THE_UPDATE = "wanted_from_the_update"

_WANTED_FROM_THE_PREVIOUS_VERSION = "wanted_from_the_previous_version"
"""Two copies can be live in one statement, so each names its own table."""

_WANTED_TO_CHECK = "wanted_to_check"

_KEPT_TIMESTEPS = "kept_timesteps"
_SNAPSHOT_WEIGHTINGS = "snapshot_weightings"

_SOURCE_NAME = "source_component_name"

_Parquet = TypeVar("_Parquet", "StoredObject", "StoredSeries")


@dataclass(frozen=True)
class SeriesToCopy(Generic[_Parquet]):
    """An instruction to copy ``series`` from ``parquet`` into a new version's parquet."""

    parquet: _Parquet
    series: list[SeriesIdentity]

    kept_timesteps: tuple[int, ...] | None = None
    """The source's timestep indexes to copy, in the order the copy numbers them from 0.
    None copies every row as it is."""

    sources: Mapping[SeriesIdentity, SeriesIdentity] = field(default_factory=dict)
    """The series whose rows a series of ``series`` takes, when it is not the series
    itself: a renamed component's. Only the component name may differ."""

    @classmethod
    def build_if_any(
        cls,
        parquet: _Parquet | None,
        series: Sequence[SeriesIdentity],
        kept_timesteps: tuple[int, ...] | None = None,
        sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
    ) -> SeriesToCopy[_Parquet] | None:
        if parquet is None or not series:
            return None
        return cls(parquet, list(series), kept_timesteps, dict(sources or {}))


@dataclass(frozen=True)
class VersionToWrite:
    document: dict[str, Any]
    """Every series tagged with the form it took."""

    series_values: Mapping[SeriesIdentity, FloatArray]
    """The values of every series that left the document."""

    series_to_copy_from_update: SeriesToCopy[StoredObject] | None = None
    """From the parquet the caller of ``NetworkWarehouse.update`` supplied."""

    series_to_copy_from_previous_version: list[SeriesIdentity] = field(default_factory=list)
    """Series the document already held in parquet, so it has no values for them. A new
    version must copy each one from the version the document came from, or it names
    numbers that nothing holds."""


def build_version_to_write(
    network: dict[str, Any],
    max_inline_length: int | None = None,
    series_values: Mapping[SeriesIdentity, FloatArray] | None = None,
) -> VersionToWrite:
    """Tag every series with its form, and take the ones too long to stay inline out.

    A series written as its ``length``, as ``NetworkModel.serialize_with_series_lengths``
    writes it, takes its values from ``series_values``.
    """
    limit = DEFAULT_MAX_INLINE_SERIES_LENGTH if max_inline_length is None else max_inline_length
    split = _SeriesSplit(limit, series_values or {})
    document = dict(network)
    if _PARAMETERS in network:
        document[_PARAMETERS] = [
            split.build_stored_parameter(parameter) for parameter in network[_PARAMETERS]
        ]
    return VersionToWrite(document, split.leaving, series_to_copy_from_previous_version=split.kept)


@dataclass(frozen=True)
class _SeriesSplit:
    max_inline_length: int
    series_values: Mapping[SeriesIdentity, FloatArray]
    leaving: dict[SeriesIdentity, FloatArray] = field(default_factory=dict)
    kept: list[SeriesIdentity] = field(default_factory=list)

    def build_stored_parameter(self, parameter: dict[str, Any]) -> dict[str, Any]:
        if parameter.get(_FORM) == _PARQUET:
            # A stored document holds none of this series' numbers, so counting what is
            # here would find nothing and retag it inline. Its numbers live in the version
            # this document came from, and the new version copies them across.
            self.kept.append(_build_identity(parameter))
            return dict(parameter)
        if not is_a_series(parameter):
            return {**parameter, _FORM: _INLINE}
        identity = _build_identity(parameter)
        values = self._find_values(identity, parameter)
        if values.size <= self.max_inline_length:
            return _build_inline_parameter(parameter, values)
        self.leaving[identity] = values
        return {**_build_parameter_without_values(parameter), _FORM: _PARQUET, _LENGTH: values.size}

    def _find_values(self, identity: SeriesIdentity, parameter: dict[str, Any]) -> FloatArray:
        if _VALUES in parameter:
            return build_float_array(parameter[_VALUES] or ())
        return self.series_values[identity]


def _build_inline_parameter(parameter: dict[str, Any], values: FloatArray) -> dict[str, Any]:
    """The values in the strings of ``NON_FINITE_BY_SPELLING``, whatever spelling they came
    in: a bare ``NaN`` token and ``null`` are older spellings."""
    serialized = serialize_json_numbers(values)
    return {**_build_parameter_without_values(parameter), _VALUES: serialized, _FORM: _INLINE}


def _build_parameter_without_values(parameter: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in parameter.items() if key not in _SPLIT_KEYS}


def is_a_series(parameter: Mapping[str, Any]) -> bool:
    """A constant is one number whatever its length says, so the limit never applies.

    A curve is excluded for a different reason. The parquet table is indexed by
    timestep, so a curve's values written there are indistinguishable from a
    per-timestep series of the same attribute, and its x coordinates have no
    column at all. A curve stays in the document however long it is.

    Absence means series: ``Parameter`` omits ``value_kind`` from the wire when it is
    the default, so comparing against "series" matches nothing a real network produces.
    """
    return parameter.get("value_kind", "") not in (ValueKind.CONSTANT, ValueKind.CURVE)


def build_held_apart_parameter(identity: dict[str, Any], length: int) -> dict[str, Any]:
    return {**identity, _FORM: _PARQUET, _LENGTH: length}


def is_held_apart(parameter: dict[str, Any]) -> bool:
    return parameter.get(_FORM) == _PARQUET


def build_parameter_identity(parameter: dict[str, Any]) -> SeriesIdentity:
    return _build_identity(parameter)


def read_series_length(parameter: Mapping[str, Any]) -> int:
    if parameter.get(_FORM) == _PARQUET:
        return int(parameter[_LENGTH])
    return len(parameter.get(_VALUES) or [])


def _build_identity(parameter: dict[str, Any]) -> SeriesIdentity:
    return SeriesIdentity(
        str(parameter.get("component_type", "")),
        str(parameter.get("component_name", "")),
        str(parameter["attribute"]),
    )


def build_document_with_kept_timesteps(
    document: dict[str, Any], kept: Sequence[int]
) -> dict[str, Any]:
    """``document`` cut to the timesteps at ``kept``: the axis, the snapshot weightings,
    each inline series' values, and each parquet series' length. The parquet itself is cut
    by the copy that ``SeriesToCopy.kept_timesteps`` names.

    Raises ValueError when ``kept`` is empty, not strictly increasing, or runs past the
    axis: the caller maps labels to indexes, so none of these reaches a person.
    """
    timesteps = list(document.get("timesteps") or [])
    _validate_kept_timesteps(kept, len(timesteps))
    cut = deepcopy(document)
    cut["timesteps"] = [timesteps[index] for index in kept]
    weightings = build_kept_snapshot_weightings(cut.pop(_SNAPSHOT_WEIGHTINGS, None) or {}, kept)
    if weightings:
        cut[_SNAPSHOT_WEIGHTINGS] = {name: list(values) for name, values in weightings.items()}
    for parameter in cut.get(_PARAMETERS, []) or []:
        if not is_a_series(parameter):
            continue
        if parameter.get(_FORM) == _PARQUET:
            parameter[_LENGTH] = len(kept)
        else:
            values = parameter.get(_VALUES) or []
            parameter[_VALUES] = [values[index] for index in kept]
    return cut


def _validate_kept_timesteps(kept: Sequence[int], count: int) -> None:
    if not kept:
        raise ValueError("a slice keeps at least one timestep")
    if any(later <= earlier for earlier, later in zip(kept, kept[1:], strict=False)):
        raise ValueError(f"the kept timestep indexes {list(kept)} are not strictly increasing")
    if kept[0] < 0 or kept[-1] >= count:
        raise ValueError(f"the kept timestep indexes run outside the {count} timestep(s) held")


def parse_partition_pair(relative: str) -> tuple[str, str]:
    """``component_type=Generator/attribute=p/part-0.parquet`` names one pair. A layout
    that stops being hive-partitioned answers empty strings and so matches nothing.
    DuckDB's ``PARTITION_BY`` percent-encodes each value, so ``p max/pu`` is held as
    ``p%20max%2Fpu``."""
    held = {
        key: unquote(value)
        for key, value in (
            segment.split("=", 1) for segment in PurePosixPath(relative).parts if "=" in segment
        )
    }
    return held.get("component_type", ""), held.get("attribute", "")


def _can_hold_a_wanted_series(relative: str, wanted: AbstractSet[tuple[str, str]]) -> bool:
    """A file outside the hive layout names no pair, so a read opens it rather than
    answering that a series it holds is short."""
    pair = parse_partition_pair(relative)
    return pair == ("", "") or pair in wanted


def parse_partition_pairs(document: dict[str, Any]) -> set[tuple[str, str]]:
    """The ``(component_type, attribute)`` pairs this document still names. A parent's
    output partitions are absent from it once its results are dropped."""
    return {
        (str(parameter.get("component_type", "")), str(parameter.get("attribute", "")))
        for parameter in document.get(_PARAMETERS) or []
    }


def list_parquet_series(document: dict[str, Any]) -> list[SeriesIdentity]:
    """The series a document sent to parquet, so it holds none of their numbers."""
    return [
        _build_identity(parameter)
        for parameter in document.get(_PARAMETERS, []) or []
        if parameter.get(_FORM) == _PARQUET
    ]


def list_inline_series(document: dict[str, Any]) -> list[SeriesIdentity]:
    """The series a document holds the numbers of, so no parquet file may hold them too."""
    return [
        _build_identity(parameter)
        for parameter in document.get(_PARAMETERS, []) or []
        if parameter.get(_FORM) == _INLINE
    ]


def holds_a_partition(document: dict[str, Any]) -> bool:
    return any(
        parameter.get(_FORM) == _PARQUET for parameter in document.get(_PARAMETERS, []) or []
    )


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


def parse_stored_network(
    document: dict[str, Any], series_values: Mapping[SeriesIdentity, FloatArray]
) -> NetworkModel:
    """A stored document as a model, with the values ``StoredSeries.read`` gives for each
    series it sent to parquet."""
    parameters = [
        _build_parameter_without_form(parameter, series_values)
        for parameter in document.get(_PARAMETERS) or []
    ]
    return NetworkModel.parse_with_series_values(
        {**document, _PARAMETERS: parameters}, series_values
    )


def parse_stored_network_awaiting_series(document: dict[str, Any]) -> NetworkAwaitingSeries:
    """A stored document as a network whose parquet series take their values in parts. Each
    must carry its ``length``."""
    parameters = [
        {key: value for key, value in parameter.items() if key != _FORM}
        for parameter in document.get(_PARAMETERS) or []
    ]
    return NetworkAwaitingSeries.parse({**document, _PARAMETERS: parameters})


def _build_parameter_without_form(
    parameter: dict[str, Any], series_values: Mapping[SeriesIdentity, FloatArray]
) -> dict[str, Any]:
    """A parameter with no form tag is inline: every series stored before the tag existed
    has none, and that is all a missing one can mean."""
    without_form = {key: value for key, value in parameter.items() if key != _FORM}
    if parameter.get(_FORM) != _PARQUET:
        return without_form
    identity = _build_identity(parameter)
    found = series_values[identity].size if identity in series_values else 0
    expected = int(parameter.get(_LENGTH, found))
    if found != expected:
        raise IncompleteSeriesError(identity, expected, found)
    return {**without_form, _LENGTH: expected}


@dataclass(frozen=True)
class StoredSeries:
    """One version's long series as parquet: a directory partitioned by component type
    and attribute.

    A constraints change, and a change of components that keeps every series in place,
    keeps its parent's partitions as they are; every other write makes its own. Two writes
    of the same rows do not give the same bytes, because DuckDB's parquet writer is not
    deterministic once it writes in parallel, so nothing may assume a written partition
    matches the version before it.
    """

    location: Path
    limits: DuckdbLimits

    def write(
        self,
        series_values: Mapping[SeriesIdentity, FloatArray],
        copy_from_update: SeriesToCopy[StoredObject] | None = None,
        copy_from_previous_version: SeriesToCopy[StoredSeries] | None = None,
        group_plan: GroupPlan | None = None,
    ) -> None:
        """Replace whatever the location held with ``series_values`` and the two copies.

        A version's partitions are written together, so a stale one left behind would be
        read as part of this version. Neither copy makes a Python object of a number:
        each goes from its parquet to this version's in the one statement below.

        ``group_plan`` says which file of its partition each series goes in, over every
        series the version holds and not only the ones written here; without it every
        series of a partition goes in one file. A caller that writes part of a version
        narrows the values and the copies to the series it writes, and the plan then puts
        each one in the file it belongs to.
        """
        self.discard()
        copied = [*_list_series(copy_from_update), *_list_series(copy_from_previous_version)]
        if not series_values and not copied:
            return
        if not copied:
            with _open_connection(self.limits) as connection:
                write_partitions(connection, series_values, self.location, group_plan)
            return
        update_parquet = copy_from_update.parquet if copy_from_update else None
        with open_series_connection(self.limits, series_values, update_parquet) as connection:
            _create_wanted_tables(connection, copy_from_update, copy_from_previous_version)
            rows_to_write = _build_rows_to_write_query(copy_from_update, copy_from_previous_version)
            partition_by = list(_PARTITION_BY)
            if group_plan:
                _create_group_plan_table(connection, group_plan.groups)
                rows_to_write = _build_grouped_rows_query(rows_to_write)
                partition_by.append(SERIES_GROUP_COLUMN)
            connection.execute(f"SET partitioned_write_flush_threshold = {_PARTITION_FLUSH_ROWS}")
            if group_plan:
                open_files = _calculate_open_files(group_plan, [*series_values, *copied])
                connection.execute(f"SET partitioned_write_max_open_files = {open_files}")
            connection.execute(
                f"COPY ({rows_to_write}) "
                f"TO {encode_sql_literal(self.location.as_posix())} "
                f"({STORED_PARQUET_OPTIONS}, PARTITION_BY ({', '.join(partition_by)}), "
                "OVERWRITE_OR_IGNORE)"
            )
            if group_plan:
                _rename_the_group_files(self.location, group_plan)

    def write_copy(self, location: Path) -> StoredSeries:
        """These files, byte for byte, at ``location``, which must not exist. Nothing is
        written there when this holds no partition."""
        if self.location.is_dir():
            copytree(self.location, location)
        return StoredSeries(location, self.limits)

    def read(self) -> dict[SeriesIdentity, FloatArray]:
        if not self.list_files():
            return {}
        with _open_connection(self.limits) as connection:
            return read_series_arrays(connection, self._build_pattern())

    def read_values(self, identities: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        """The numbers of the named series alone, in timestep order, as
        ``ParquetSeriesReader.read_values`` answers them for an incoming parquet."""
        if not identities or not self.list_files():
            return {}
        with _open_connection(self.limits) as connection:
            _create_wanted_table(connection, identities, _WANTED_FROM_THE_PREVIOUS_VERSION)
            return read_series_arrays(
                connection, self._build_pattern(), _WANTED_FROM_THE_PREVIOUS_VERSION
            )

    def _build_pattern(self) -> str:
        return f"{self.location.as_posix()}/**/*.parquet"

    def list_files(self) -> list[Path]:
        """Every parquet file, in a fixed order, for an adapter that stores them one by
        one rather than as a directory."""
        if not self.location.is_dir():
            return []
        return sorted(self.location.rglob("*.parquet"))

    def build_relative_name(self, file: Path) -> str:
        return file.relative_to(self.location).as_posix()

    def discard_partitions_except(self, wanted: AbstractSet[tuple[str, str]]) -> None:
        """Every file whose ``(component_type, attribute)`` pair is not in ``wanted``, so
        the files that stay are the ones written before, byte for byte."""
        for file in self.list_files():
            if parse_partition_pair(self.build_relative_name(file)) not in wanted:
                file.unlink()

    def list_partition_files(self, wanted: AbstractSet[tuple[str, str]]) -> list[Path]:
        """Every file that can hold a series of ``wanted``, for a read that must open no
        other partition of a directory holding every one."""
        return [
            file
            for file in self.list_files()
            if _can_hold_a_wanted_series(self.build_relative_name(file), wanted)
        ]

    def list_files_holding(self, lengths: Mapping[SeriesIdentity, int]) -> list[Path]:
        """The files that hold the series ``lengths`` names, each with the length its
        document gives. A partition split into groups gives only the files of the wanted
        series' groups. A partition whose narrowed files hold a wanted series short of its
        length gives every file, so a file that breaks its name's promise cannot make a
        read answer a short series."""
        files = self.list_partition_files({build_partition_pair(identity) for identity in lengths})
        partitions = build_partition_files(
            [self.build_relative_name(file) for file in files], list(lengths)
        )
        short = self.list_short_partitions(partitions, lengths)
        return [self.build_path(relative) for relative in list_files_to_read(partitions, short)]

    def list_short_partitions(
        self,
        partitions: Mapping[tuple[str, str], PartitionFiles],
        lengths: Mapping[SeriesIdentity, int],
    ) -> list[tuple[str, str]]:
        """Each narrowed partition whose narrowed files, read from this directory, do not
        hold a series ``lengths`` names in as many rows as its length, under as many
        indexes, from index 0 to its length less one.

        A check that outgrows the memory limit names every narrowed partition, so a read
        that cannot prove its narrowed files opens the whole partition.
        """
        narrowed = {pair for pair, partition in partitions.items() if partition.is_narrowed}
        checked = [identity for identity in lengths if build_partition_pair(identity) in narrowed]
        if not checked:
            return []
        files = [self.build_path(name) for pair in narrowed for name in partitions[pair].narrowed]
        # duckdb is imported here, never at module level: building a warehouse must load no
        # driver, which `libs/tz_ps_datawarehouse/tests/test_import_isolation.py` holds.
        import duckdb

        try:
            held = self._read_held_indexes(checked, files) if files else {}
        except duckdb.OutOfMemoryException:
            return sorted(narrowed)
        short = {
            build_partition_pair(identity)
            for identity in checked
            if held.get(identity) != _HeldIndexes.build_whole(lengths[identity])
        }
        return sorted(short)

    def _read_held_indexes(
        self, wanted: Sequence[SeriesIdentity], files: Sequence[Path]
    ) -> dict[SeriesIdentity, _HeldIndexes]:
        with _open_connection(self.limits) as connection:
            _create_wanted_table(connection, wanted, _WANTED_TO_CHECK)
            return _read_held_indexes_of_wanted_series(connection, files)

    def build_path(self, relative: str) -> Path:
        return self.location / relative

    def discard(self) -> None:
        if self.location.exists():
            rmtree(self.location)


@dataclass(frozen=True)
class PartitionFiles:
    every: list[str]
    narrowed: list[str]

    @property
    def is_narrowed(self) -> bool:
        return len(self.narrowed) < len(self.every)


def build_partition_files(
    relatives: Sequence[str], wanted: Collection[SeriesIdentity]
) -> dict[tuple[str, str], PartitionFiles]:
    """``relatives`` names files below a version's series directory."""
    by_pair: dict[tuple[str, str], list[str]] = {}
    for relative in relatives:
        by_pair.setdefault(parse_partition_pair(relative), []).append(relative)
    names_by_pair: dict[tuple[str, str], list[str]] = {}
    for identity in wanted:
        names_by_pair.setdefault(build_partition_pair(identity), []).append(identity.component_name)
    return {
        pair: _build_partition_files_of(files, names_by_pair.get(pair, []))
        for pair, files in by_pair.items()
    }


def _build_partition_files_of(files: list[str], component_names: list[str]) -> PartitionFiles:
    """Files that name no wanted series' partition, such as those outside the hive layout,
    are all kept, because a read cannot tell which series they hold."""
    if not component_names:
        return PartitionFiles(files, files)
    return PartitionFiles(files, list_group_files_holding(files, component_names))


def list_files_to_read(
    partitions: Mapping[tuple[str, str], PartitionFiles], short: Collection[tuple[str, str]]
) -> list[str]:
    return [
        relative
        for pair, partition in partitions.items()
        for relative in (partition.every if pair in short else partition.narrowed)
    ]


def build_partition_pair(identity: SeriesIdentity) -> tuple[str, str]:
    return identity.component_type, identity.attribute


class _HeldIndexes(NamedTuple):
    rows: int
    indexes: int
    lowest: int
    highest: int
    fractional_indexes: int

    @classmethod
    def build_whole(cls, length: int) -> _HeldIndexes:
        return cls(length, length, 0, length - 1, 0)


def _read_held_indexes_of_wanted_series(
    connection: duckdb.DuckDBPyConnection, files: Sequence[Path]
) -> dict[SeriesIdentity, _HeldIndexes]:
    identity = ", ".join(_IDENTITY_COLUMNS)
    # The distinct count holds every index of every wanted series, so it outgrows a small
    # memory limit where the count alone fits; its caller then reads the whole partition.
    # The fractional count is there because the rest read 0, 0.5, 2 as a whole series of 3.
    found = connection.execute(
        f"SELECT {identity}, count(*), count(DISTINCT timestep_index), "
        "min(timestep_index), max(timestep_index), "
        "count(*) FILTER (WHERE timestep_index <> floor(timestep_index)) "
        f"FROM read_parquet({_encode_file_list(files)}, hive_partitioning=true, "
        "hive_types_autocast=false) "
        f"SEMI JOIN {_WANTED_TO_CHECK} USING ({identity}) "
        f"WHERE {_IS_HELD} "
        "GROUP BY ALL"
    ).fetchall()
    return {
        SeriesIdentity(*(str(column) for column in row[:3])): _HeldIndexes(
            *(int(number) for number in row[3:])
        )
        for row in found
    }


@contextmanager
def open_series_connection(
    limits: DuckdbLimits,
    series_values: Mapping[SeriesIdentity, FloatArray],
    parquet: StoredObject | None = None,
    named: Mapping[str, StoredObject] | None = None,
) -> Iterator[duckdb.DuckDBPyConnection]:
    """A connection whose ``SERIES_VIEW`` holds ``series_values``. Its scratch folder is
    removed after the connection closes, because Windows cannot remove a file that is
    open."""
    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory(dir=limits.temp_directory) as scratch,
        _open_connection(limits, parquet, named) as connection,
    ):
        create_series_view(connection, series_values, Path(scratch))
        yield connection


@contextmanager
def _open_connection(
    limits: DuckdbLimits,
    parquet: StoredObject | None = None,
    named: Mapping[str, StoredObject] | None = None,
) -> Iterator[duckdb.DuckDBPyConnection]:
    """``parquet`` registers the filesystem that resolves ``SERIES_URL``, and each of
    ``named`` beside it, so a statement can name an object without holding its key.

    The connection spills into a folder of its own, removed after it closes, because two
    connections that share one corrupt each other's blocks. Nothing serialises these
    reads: a compiled aggregate takes no lock, and a second process on the same storage
    root spills under it too.
    """
    import duckdb

    limits.temp_directory.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=limits.temp_directory) as spilling:
        connection = duckdb.connect()
        try:
            for statement in limits.build_statements_in(Path(spilling)):
                connection.execute(statement)
            if parquet is not None:
                connection.register_filesystem(StoredObjectFileSystem(series=parquet, named=named))
            yield connection
        finally:
            connection.close()


_GROUP_PLAN = "series_group_plan"


def _calculate_open_files(group_plan: GroupPlan, identities: Collection[SeriesIdentity]) -> int:
    """One writer for each file the ``COPY`` writes, bounded by the descriptors this
    process may open.

    DuckDB closes an idle writer once the ``COPY`` holds this many files open, and writes
    another file for a group whose rows arrive again, which no later save joins back
    (#3155). Each open writer holds a descriptor, so a plan above the budget keeps the
    budget and splits some groups rather than losing the save: measured on macOS, a save
    of 300 groups under a soft limit of 256 raised ``Too many open files`` at a limit of
    256 and wrote one file for each group at 248."""
    files = _calculate_files_to_write(group_plan, identities)
    return max(_DUCKDB_OPEN_FILES, min(files, _calculate_descriptor_budget()))


def _calculate_files_to_write(group_plan: GroupPlan, identities: Collection[SeriesIdentity]) -> int:
    return len(
        {
            (identity.component_type, identity.attribute, group_plan.find_group_or_zero(identity))
            for identity in identities
        }
    )


def _calculate_descriptor_budget() -> int:
    """Half of this process's descriptors, which leaves the rest for the source parquet,
    the database, git and the files the caller holds."""
    if resource is None:
        return sys.maxsize
    soft, _ = resource.getrlimit(resource.RLIMIT_NOFILE)
    if soft == resource.RLIM_INFINITY:
        return sys.maxsize
    return soft // 2


def _create_group_plan_table(
    connection: duckdb.DuckDBPyConnection, group_plan: Mapping[SeriesIdentity, int]
) -> None:
    """One row for each series the version holds, which is about 12,500 for a year of
    hourly results.

    One statement over four column arrays, not ``executemany`` over the rows: 50,000
    series take 0.08 s this way and 5.6 s the other way.
    """
    columns = ", ".join(f"{name} VARCHAR" for name in _IDENTITY_COLUMNS)
    connection.execute(f"CREATE TABLE {_GROUP_PLAN} ({columns}, {SERIES_GROUP_COLUMN} INTEGER)")
    rows = [[*identity, group] for identity, group in group_plan.items()]
    types = ["VARCHAR"] * len(_IDENTITY_COLUMNS) + ["INTEGER"]
    unnested = ", ".join(f"unnest(?::{name}[])" for name in types)
    connection.execute(
        f"INSERT INTO {_GROUP_PLAN} SELECT {unnested}",
        [list(column) for column in zip(*rows, strict=True)],
    )


def _build_grouped_rows_query(rows_to_write: str) -> str:
    """The rows with the file each one goes in. A series the plan does not name goes in
    file 0, which is where a single-file partition puts every series."""
    return (
        f"SELECT rows.*, coalesce(plan.{SERIES_GROUP_COLUMN}, 0) AS {SERIES_GROUP_COLUMN} "
        f"FROM ({rows_to_write}) AS rows "
        f"LEFT JOIN {_GROUP_PLAN} AS plan USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


def _rename_the_group_files(location: Path, group_plan: GroupPlan) -> None:
    """DuckDB writes each group to a hive directory of its own, which no reader expects;
    the files move up beside the partition's other files, named for their group."""
    for folder in sorted(location.glob(f"*/*/{SERIES_GROUP_COLUMN}=*")):
        group = int(folder.name.split("=", 1)[1])
        relative = folder.relative_to(location).as_posix()
        count = group_plan.find_count(parse_partition_pair(relative))
        for part, file in enumerate(sorted(folder.glob("*.parquet"))):
            file.rename(folder.parent / build_group_file_name(group, count, part))
        rmtree(folder)


def _list_series(
    copy: SeriesToCopy[StoredObject] | SeriesToCopy[StoredSeries] | None,
) -> list[SeriesIdentity]:
    return list(copy.series) if copy is not None else []


def _create_wanted_tables(
    connection: duckdb.DuckDBPyConnection,
    copy_from_update: SeriesToCopy[StoredObject] | None,
    copy_from_previous_version: SeriesToCopy[StoredSeries] | None,
) -> None:
    if copy_from_update is not None and copy_from_update.series:
        _create_wanted_table(connection, copy_from_update.series, _WANTED_FROM_THE_UPDATE)
    if copy_from_previous_version is not None and copy_from_previous_version.series:
        _create_wanted_sources_table(
            connection, copy_from_previous_version, _WANTED_FROM_THE_PREVIOUS_VERSION
        )
        if copy_from_previous_version.kept_timesteps is not None:
            _create_kept_timesteps_table(connection, copy_from_previous_version.kept_timesteps)


def _create_kept_timesteps_table(
    connection: duckdb.DuckDBPyConnection, kept: Sequence[int]
) -> None:
    connection.execute(
        f"CREATE TABLE {_KEPT_TIMESTEPS} (source_index INTEGER, timestep_index INTEGER)"
    )
    connection.executemany(
        f"INSERT INTO {_KEPT_TIMESTEPS} VALUES (?, ?)",
        [[source, position] for position, source in enumerate(kept)],
    )


def _build_rows_to_write_query(
    copy_from_update: SeriesToCopy[StoredObject] | None,
    copy_from_previous_version: SeriesToCopy[StoredSeries] | None,
) -> str:
    """Names the tables ``_create_wanted_tables`` creates, so that must run first."""
    parts = [f"SELECT * FROM {SERIES_VIEW}"]
    if copy_from_update is not None and copy_from_update.series:
        parts.append(_build_update_rows_query(_WANTED_FROM_THE_UPDATE))
    if copy_from_previous_version is not None and copy_from_previous_version.series:
        parts.append(
            _build_previous_version_rows_query(
                copy_from_previous_version.parquet,
                _WANTED_FROM_THE_PREVIOUS_VERSION,
                copy_from_previous_version.kept_timesteps is not None,
            )
        )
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


def _create_wanted_sources_table(
    connection: duckdb.DuckDBPyConnection, copy: SeriesToCopy[StoredSeries], table: str
) -> None:
    """As ``_create_wanted_table``, with the component name each series takes its rows
    from."""
    columns = ", ".join(f"{name} VARCHAR" for name in (*_IDENTITY_COLUMNS, _SOURCE_NAME))
    connection.execute(f"CREATE TABLE {table} ({columns})")
    connection.executemany(
        f"INSERT INTO {table} VALUES (?, ?, ?, ?)",
        [
            [*identity, copy.sources.get(identity, identity).component_name]
            for identity in copy.series
        ],
    )


def _build_update_rows_query(table: str, url: str = SERIES_URL) -> str:
    return (
        f"SELECT {', '.join(SERIES_COLUMNS)} "
        f"FROM read_parquet({encode_sql_literal(url)}) "
        f"SEMI JOIN {table} USING ({', '.join(_IDENTITY_COLUMNS)})"
    )


def _build_previous_version_rows_query(
    parquet: StoredSeries,
    table: str,
    renumbers: bool = False,
    files: Sequence[Path] | None = None,
    window: TimestepWindow = WHOLE_AXIS,
) -> str:
    """``hive_partitioning`` because the component type and the attribute are in the
    directory names, not in the files. The join names each row by the series that takes
    it, which ``_create_wanted_sources_table`` lists. ``renumbers`` joins the table
    ``_create_kept_timesteps_table`` made, which drops every other timestep. ``files``
    names the partition files to read, where the directory holds partitions this query
    wants none of; without it the query reads every partition the directory holds.
    ``window`` goes in the same query block as the scan, so DuckDB drops a row as it reads
    it. It prunes no row group: a partition holds one series after another, so every row
    group spans the whole axis."""
    partitions = _encode_partitions_to_read(parquet, files)
    held = (
        "SELECT stored.component_type, wanted.component_name, stored.attribute, "
        "stored.timestep_index, stored.value "
        f"FROM read_parquet({partitions}, hive_partitioning=true) AS stored "
        f"JOIN {table} AS wanted ON stored.component_type = wanted.component_type "
        f"AND stored.component_name = wanted.{_SOURCE_NAME} "
        "AND stored.attribute = wanted.attribute"
        + build_window_clause(window, "stored.timestep_index")
    )
    if not renumbers:
        return held
    return (
        f"SELECT {', '.join(_IDENTITY_COLUMNS)}, kept.timestep_index, held.value "
        f"FROM ({held}) AS held "
        f"JOIN {_KEPT_TIMESTEPS} AS kept ON held.timestep_index = kept.source_index"
    )


def build_window(selection: SeriesSelection | None) -> TimestepWindow:
    return WHOLE_AXIS if selection is None else selection.window


LARGEST_TIMESTEP_INDEX = 2**31 - 1
"""A stored ``timestep_index`` is an INTEGER and a PostgreSQL array subscript is a signed
32-bit integer, so no axis reaches this. A bound is clamped to it before it is written into
SQL, because Python refuses to spell an integer of more than 4,300 digits at all."""


def normalise_timestep_index(bound: int) -> int:
    return min(max(int(bound), 0), LARGEST_TIMESTEP_INDEX)


def build_window_clause(window: TimestepWindow, column: str) -> str:
    """The WHERE clause that keeps the rows ``window`` names, and the empty string for the
    whole axis. Each bound is an int, so it is safe inside the text."""
    bounds = [f"{column} >= {normalise_timestep_index(window.start)}"] if window.start else []
    if window.stop is not None:
        bounds.append(f"{column} < {normalise_timestep_index(window.stop)}")
    if not bounds:
        return ""
    return " WHERE " + " AND ".join(bounds)


def _encode_partitions_to_read(parquet: StoredSeries, files: Sequence[Path] | None) -> str:
    if files is None:
        return encode_sql_literal(f"{parquet.location.as_posix()}/**/*.parquet")
    return _encode_file_list(files)


def _encode_file_list(files: Sequence[Path]) -> str:
    """The files themselves, never a glob: a storage root holding "[" names a character
    class, and the statement would then match no file and raise."""
    return f"[{', '.join(encode_sql_literal(file.as_posix()) for file in files)}]"


class SeriesReader(Protocol):
    """What ``build_version_with_incoming_series`` asks of the incoming parquet. An
    implementer must answer the same lengths every call: the caller reads them once and
    tags the document from that answer."""

    @property
    def parquet(self) -> StoredObject: ...

    @property
    def max_inline_length(self) -> int | None: ...

    def read_lengths(self) -> dict[SeriesIdentity, int]: ...

    def read_incomplete_series(self) -> dict[SeriesIdentity, IncompleteSeries]: ...

    def read_values(
        self, identities: Sequence[SeriesIdentity]
    ) -> dict[SeriesIdentity, FloatArray]: ...


@dataclass(frozen=True)
class ParquetSeriesReader:
    """The series in one parquet object, from a solve or from a person's change, read
    through the object and never through a path."""

    parquet: StoredObject
    limits: DuckdbLimits
    max_inline_length: int | None = None
    """Which of these series are short enough to go back in the document."""

    def read_lengths(self) -> dict[SeriesIdentity, int]:
        """Without reading one of the numbers."""
        return {length.identity: length.rows for length in self._series_lengths}

    def read_incomplete_series(self) -> dict[SeriesIdentity, IncompleteSeries]:
        """Each series holding a NULL value, with its rows and the rows holding a number.

        A reader of the values skips a NULL row, so such a series comes back shorter than
        ``read_lengths`` answers. PostgreSQL keeps the NULL in its stored array and reads it
        as a NaN, so only a caller writing the file layout asks this.
        """
        return {
            length.identity: IncompleteSeries(length.rows, length.values)
            for length in self._series_lengths
            if length.values < length.rows
        }

    @cached_property
    def _series_lengths(self) -> list[_SeriesLength]:
        """Read once: the query groups over every row of the object, and a write asks for
        the lengths and then for the incomplete series of the same object.

        ``count(value)`` counts the rows holding a number, beside the rows themselves.
        """
        with _open_connection(self.limits, self.parquet) as connection:
            found = connection.execute(
                f"SELECT {', '.join(_IDENTITY_COLUMNS)}, count(*), "
                "count(DISTINCT timestep_index), min(timestep_index), max(timestep_index), "
                "count(value) "
                f"FROM read_parquet({encode_sql_literal(SERIES_URL)}) "
                "GROUP BY ALL"
            ).fetchall()
        return _validate_indexes([_parse_series_length(row) for row in found])

    def read_values(self, identities: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        """The numbers of the series that go back into the document, in timestep order."""
        if not identities:
            return {}
        with _open_connection(self.limits, self.parquet) as connection:
            _create_wanted_table(connection, identities, _WANTED_FROM_THE_UPDATE)
            return read_series_arrays(connection, SERIES_URL, _WANTED_FROM_THE_UPDATE)


def read_unchanged_series(
    held_apart: StoredSeries,
    incoming: StoredObject,
    identities: Sequence[SeriesIdentity],
    limits: DuckdbLimits,
    sources: Mapping[SeriesIdentity, SeriesIdentity] | None = None,
) -> set[SeriesIdentity]:
    """Those of ``identities`` whose every value in ``incoming`` equals the held one as a
    float64, ``held_apart`` holding a series of ``sources`` under the series it names.
    DuckDB's ``=`` takes a NaN as equal to a NaN. Only the named series are read, and no
    number leaves DuckDB."""
    if not identities or not held_apart.list_files():
        return set()
    with _open_connection(limits, incoming) as connection:
        _create_wanted_table(connection, identities, _WANTED_FROM_THE_UPDATE)
        _create_wanted_sources_table(
            connection,
            SeriesToCopy(held_apart, list(identities), sources=dict(sources or {})),
            _WANTED_FROM_THE_PREVIOUS_VERSION,
        )
        held = _build_previous_version_rows_query(held_apart, _WANTED_FROM_THE_PREVIOUS_VERSION)
        identity = ", ".join(_IDENTITY_COLUMNS)
        found = connection.execute(
            f"SELECT {identity} "
            f"FROM ({_build_update_rows_query(_WANTED_FROM_THE_UPDATE)}) AS incoming "
            f"LEFT JOIN ({held}) AS held USING ({identity}, timestep_index) "
            "GROUP BY ALL "
            "HAVING bool_and(coalesce(incoming.value = held.value, false))"
        ).fetchall()
    return {SeriesIdentity(*(str(column) for column in row)) for row in found}


@dataclass(frozen=True)
class _SeriesLength:
    identity: SeriesIdentity
    rows: int
    misindexing: str | None
    values: int = 0
    """The rows holding a number. Below ``rows`` the series holds a NULL."""


class IncompleteSeries(NamedTuple):
    """One series' rows, and the rows of it that hold a number."""

    rows: int
    values: int


def _validate_indexes(parsed: list[_SeriesLength]) -> list[_SeriesLength]:
    """Raises MisindexedSeriesError naming every misindexed series, not only the first."""
    misindexed = [
        MisindexedSeries(length.identity, length.misindexing)
        for length in parsed
        if length.misindexing is not None
    ]
    if misindexed:
        raise MisindexedSeriesError(sorted(misindexed, key=lambda series: series.identity))
    return parsed


def _parse_series_length(row: Sequence[Any]) -> _SeriesLength:
    component_type, component_name, attribute, rows, distinct, lowest, highest, values = row
    identity = SeriesIdentity(str(component_type), str(component_name), str(attribute))
    # The lowest index needs its own check: -1, 0, 2 holds three rows over three distinct
    # indexes whose highest is 2, so only the lowest tells it apart from a dense series.
    # Compared without int(), which would round 0.5 and 1.5 into a dense 0 and 1.
    if int(distinct) == int(rows) and lowest == 0 and highest == int(rows) - 1:
        return _SeriesLength(identity, int(rows), None, int(values))
    return _SeriesLength(
        identity,
        int(rows),
        f"series {attribute!r} of {component_type} {component_name!r} holds {rows} "
        f"row(s) over {distinct} distinct timestep index(es), running {lowest} to "
        f"{highest}; a series must hold 0 to {int(rows) - 1} once each",
        int(values),
    )


def build_version_with_incoming_series(
    version_to_write: VersionToWrite, reader: SeriesReader | None
) -> VersionToWrite:
    """The incoming series replace whatever the version held under the same names."""
    if reader is None:
        return version_to_write
    limit = (
        DEFAULT_MAX_INLINE_SERIES_LENGTH
        if reader.max_inline_length is None
        else reader.max_inline_length
    )
    lengths = _build_lengths_of_held_components(version_to_write.document, reader.read_lengths())
    _validate_every_series_is_whole(reader, set(lengths))
    document = _build_document_without_dropped(version_to_write.document, set(lengths))
    claimed = [identity for identity, length in lengths.items() if length > limit]
    inline = _read_whole_values(
        reader, {identity: length for identity, length in lengths.items() if length <= limit}
    )
    parameters = document.setdefault(_PARAMETERS, [])
    for identity, length in lengths.items():
        parameters.append(_build_supplied_parameter(identity, length, inline.get(identity)))
    return VersionToWrite(
        document,
        _build_series_values_without_dropped(version_to_write.series_values, set(lengths)),
        SeriesToCopy(reader.parquet, claimed),
        [
            identity
            for identity in version_to_write.series_to_copy_from_previous_version
            if identity not in lengths
        ],
    )


def _validate_every_series_is_whole(reader: SeriesReader, kept: set[SeriesIdentity]) -> None:
    """The file layout holds a series as its rows alone, so a NULL row would store a length
    the numbers do not fill. A read of the values catches that for a series going back into
    the document; this catches it for one going to parquet as well."""
    incomplete = reader.read_incomplete_series()
    for identity in sorted(kept & set(incomplete)):
        raise IncompleteSeriesError(identity, *incomplete[identity])


def _read_whole_values(
    reader: SeriesReader, lengths: Mapping[SeriesIdentity, int]
) -> dict[SeriesIdentity, FloatArray]:
    """Raises IncompleteSeriesError for a series that holds a NULL value: ``read_lengths``
    counts its row, and ``read_values`` skips it."""
    values = reader.read_values(sorted(lengths))
    for identity, length in lengths.items():
        found = values[identity].size if identity in values else 0
        if found != length:
            raise IncompleteSeriesError(identity, length, found)
    return values


def build_version_without_removed_series(
    version_to_write: VersionToWrite, removed_series: AbstractSet[SeriesIdentity]
) -> VersionToWrite:
    """Drop each removed series from the document, the values that left it and the series
    kept from the previous version, and write nothing in its place."""
    if not removed_series:
        return version_to_write
    return VersionToWrite(
        _build_document_without_dropped(version_to_write.document, removed_series),
        _build_series_values_without_dropped(version_to_write.series_values, removed_series),
        version_to_write.series_to_copy_from_update,
        [
            identity
            for identity in version_to_write.series_to_copy_from_previous_version
            if identity not in removed_series
        ],
    )


def build_version_copying_only(
    version_to_write: VersionToWrite, wanted: AbstractSet[SeriesIdentity] | None
) -> VersionToWrite:
    """The version copying only ``wanted`` of the series it keeps from the previous
    version, for a caller writing part of a version and carrying the rest. ``None`` copies
    every one of them."""
    if wanted is None:
        return version_to_write
    return VersionToWrite(
        version_to_write.document,
        version_to_write.series_values,
        version_to_write.series_to_copy_from_update,
        [
            identity
            for identity in version_to_write.series_to_copy_from_previous_version
            if identity in wanted
        ],
    )


def _build_series_values_without_dropped(
    series_values: Mapping[SeriesIdentity, FloatArray], dropped: AbstractSet[SeriesIdentity]
) -> dict[SeriesIdentity, FloatArray]:
    """``build_version_to_write`` has already taken each over-limit series out of the
    document and into ``series_values``, so leaving a dropped one here writes both its old
    numbers and any new ones into one parquet, under a document declaring a single
    length.
    """
    return {
        identity: values for identity, values in series_values.items() if identity not in dropped
    }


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


def _build_document_without_dropped(
    document: dict[str, Any], dropped: AbstractSet[SeriesIdentity]
) -> dict[str, Any]:
    """Left in place a replaced series would give the document two parameters of one
    identity, which saves and then fails to load.

    The component's own field goes too. One attribute holds one value, so a constant the
    field carried is replaced rather than shadowed: leaving it there would let a later
    removal uncover a number the caller had already written over.
    """
    copied = dict(document)
    copied[_PARAMETERS] = [
        parameter
        for parameter in document.get(_PARAMETERS, []) or []
        if _build_identity(parameter) not in dropped
    ]
    if document.get(_COMPONENTS):
        copied[_COMPONENTS] = _build_components_without_dropped_fields(
            document[_COMPONENTS], dropped
        )
    return copied


def _build_components_without_dropped_fields(
    components: list[dict[str, Any]], dropped: AbstractSet[SeriesIdentity]
) -> list[dict[str, Any]]:
    attributes_by_key: dict[tuple[str, str], set[str]] = {}
    for component_type, name, attribute in dropped:
        attributes_by_key.setdefault((component_type, name), set()).add(attribute)
    return [
        _build_component_without(
            component,
            attributes_by_key.get(
                (str(component.get("component_type")), str(component.get("name"))), set()
            ),
        )
        for component in components
    ]


def _build_component_without(component: dict[str, Any], attributes: set[str]) -> dict[str, Any]:
    if not attributes:
        return component
    return {key: value for key, value in component.items() if key not in attributes}


def _build_supplied_parameter(
    identity: SeriesIdentity, length: int, values: FloatArray | None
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
        parameter[_VALUES] = serialize_json_numbers(values)
    return parameter
