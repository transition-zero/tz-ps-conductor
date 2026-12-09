"""Compare the stored series layout with layouts clustered by time, on one partition.

Usage:

- ``measure_series_layouts.py report <file> [--layouts current,sorted,month,week,month_only]
  [--repeats 5] [--component-type Generator] [--attribute p_max_pu] [--root DIR]``
- ``measure_series_layouts.py anchor <file> [--component-type ...] [--attribute ...]``
  prints the anchor alone.

The script imports ``file`` into a git warehouse and saves one series again, so the
import's version becomes an older version. A read of an older version extracts the
partition's files out of git, which is the path issue #3134 measures.

It then prints two things.

1. **The anchor.** The four reads of the older version through ``Project.read_series``,
   with every file ``_git.extract_blobs`` extracts counted. This is the shipped read path,
   so it says what a layout has to beat.
2. **The layout table.** The chosen partition, written again under each layout and
   committed into a git repository of its own, then read by one harness that extracts the
   files the layout lets it narrow to, validates them and scans them. Every layout goes
   through that one harness, ``current`` included, so the rows compare with each other.

The harness is not the shipped read path: it reads one partition, and it narrows by time,
which no shipped reader does. Its ``current`` row and the anchor measure the same work, so
the two together say how much of the anchor the harness accounts for.

Each time is the median of ``--repeats`` runs after one warm-up run, in one process, so a
later layout reads a warmer page cache than an earlier one. Run it on a quiet machine and
record the load average beside the numbers.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any, TypeVar

import duckdb
from tz_ps_datawarehouse import (
    StorageConfig,
    Warehouse,
    WarehouseDependencies,
    WarehouseKind,
    build_persistence,
)
from tz_ps_datawarehouse.adapters.outbound import _series_files
from tz_ps_datawarehouse.adapters.outbound._series_view import STORED_PARQUET_OPTIONS
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import HeldSeries, ProjectModel, VersionId

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import build_object_store, get_network_file_formats
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_file_formats import get_network_file_reader
from tz_ps_conductor.project import Project
from tz_ps_conductor.series_patch import SeriesItem, SeriesStagingSpace

_PROJECT = "bench"
_NETWORK = "net"
_FRAMEWORK = "pypsa"
_SERIES_DIRECTORY = "series"
_PARTITION_FLUSH_ROWS = 122_880
_MONTH_TIMESTEPS = 730
_WEEK_TIMESTEPS = 168
_DAY_TIMESTEPS = 24
_WARM_UP_RUNS = 1

T = TypeVar("T")


@dataclass(frozen=True)
class Layout:
    """How one partition's rows are spread over files, and how they are ordered inside a
    file. ``block_timesteps`` of None puts no time block in the path."""

    name: str
    block_timesteps: int | None
    is_grouped: bool
    orders_by_timestep: bool

    @property
    def partition_columns(self) -> list[str]:
        columns = ["series_group"] if self.is_grouped else []
        return columns + (["time_block"] if self.block_timesteps else [])


_LAYOUTS = {
    "current": Layout("current", None, True, False),
    "sorted": Layout("sorted", None, True, True),
    "month": Layout("month", _MONTH_TIMESTEPS, True, True),
    "week": Layout("week", _WEEK_TIMESTEPS, True, True),
    "month_only": Layout("month_only", _MONTH_TIMESTEPS, False, True),
}


@dataclass(frozen=True)
class Query:
    """One read of the partition: a half-open timestep window, over every series or over
    one."""

    name: str
    start: int
    stop: int | None
    reads_one_series: bool


_QUERIES = (
    Query("24 hours, every series", 0, _DAY_TIMESTEPS, False),
    Query("one week, every series", 0, _WEEK_TIMESTEPS, False),
    Query("full year, every series", 0, None, False),
    Query("one series, full year", 0, None, True),
    Query("one series, one week", 0, _WEEK_TIMESTEPS, True),
)


@dataclass(frozen=True)
class Partition:
    """The one partition under test: where its files are, which series it holds, and how
    long the time axis is."""

    files: list[Path]
    component_type: str
    attribute: str
    lengths: dict[str, int]
    timestep_count: int

    @property
    def stored_bytes(self) -> int:
        return sum(file.stat().st_size for file in self.files)

    def build_one_name(self) -> str:
        """The series the single-series queries read, the longest one, so no query reads a
        series the partition barely holds."""
        return max(self.lengths, key=lambda name: (self.lengths[name], name))


@dataclass(frozen=True)
class WrittenLayout:
    """One layout's files, the git repository holding them, and what writing it cost."""

    layout: Layout
    root: Path
    commit_sha: str
    relatives: list[str]
    write_seconds: float
    commit_seconds: float
    stored_bytes: int
    git_bytes: int


@dataclass(frozen=True)
class Reading:
    """What one query cost against one layout."""

    query: Query
    files: int
    read_bytes: int
    row_groups: int
    row_groups_read: int
    extract_seconds: float
    setup_seconds: float
    validate_seconds: float
    scan_seconds: float

    @property
    def total_seconds(self) -> float:
        return self.extract_seconds + self.setup_seconds + self.validate_seconds + self.scan_seconds


@dataclass(frozen=True)
class Edit:
    """What one series' save cost against one layout."""

    files: int
    written_bytes: int
    seconds: float


def main(argv: Sequence[str]) -> int:
    arguments = _build_parser().parse_args(argv)
    if arguments.command == "anchor":
        return _report_anchor(arguments)
    return _report_layouts(arguments)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("report", "anchor"))
    parser.add_argument("file", type=Path)
    parser.add_argument("--layouts", default=",".join(_LAYOUTS))
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--component-type", default="Generator")
    parser.add_argument("--attribute", default="p_max_pu")
    parser.add_argument("--root", type=Path, default=None)
    return parser


def _report_anchor(arguments: argparse.Namespace) -> int:
    with _open_root(arguments.root) as root, _open_project(root) as (project, warehouse):
        _import_network(warehouse, arguments.file)
        older = _write_one_series_again(project)
        print(_build_anchor_table(_measure_anchor(project, older, arguments)))
    return 0


def _report_layouts(arguments: argparse.Namespace) -> int:
    with _open_root(arguments.root) as root:
        with _open_project(root) as (project, warehouse):
            older = _prepare_network(project, warehouse, arguments.file)
            anchor = _measure_anchor(project, older, arguments)
            partition = _find_partition(root, arguments.component_type, arguments.attribute)
            written = _write_layouts(partition, root / "layouts", _read_layouts(arguments))
        print(_build_report(arguments, partition, anchor, written, root))
    return 0


def _read_layouts(arguments: argparse.Namespace) -> list[Layout]:
    names = [name.strip() for name in arguments.layouts.split(",") if name.strip()]
    unknown = [name for name in names if name not in _LAYOUTS]
    if unknown:
        raise SystemExit(f"unknown layouts: {', '.join(unknown)}")
    return [_LAYOUTS[name] for name in names]


@contextmanager
def _open_root(given: Path | None) -> Iterator[Path]:
    if given is not None:
        given.mkdir(parents=True, exist_ok=True)
        yield given
        return
    with tempfile.TemporaryDirectory() as folder:
        yield Path(folder)


@contextmanager
def _open_project(root: Path) -> Iterator[tuple[Project, Warehouse]]:
    storage = StorageConfig(warehouse_kind=WarehouseKind.GIT, root_path=str(root))
    persistence = build_persistence(
        WarehouseDependencies(storage=storage, object_store=build_object_store(storage))
    )
    try:
        warehouse = persistence.warehouse
        if not warehouse.projects.exists(_PROJECT):
            warehouse.projects.create(ProjectModel(name=_PROJECT))
        staging = SeriesStagingSpace(build_object_store(storage), storage.duckdb_limits)
        factory = Project.build_factory(warehouse, staging)
        yield factory.get(_PROJECT), warehouse
    finally:
        persistence.stop()


def _prepare_network(project: Project, warehouse: Warehouse, file: Path) -> VersionId:
    """The import's version id, importing ``file`` and saving one series again first
    unless a ``--root`` given before already holds both. A re-run of the same root reads
    the same bytes without paying for the import again."""
    versions = _list_versions(project)
    if len(versions) > 1:
        return versions[0]
    if not versions:
        _import_network(warehouse, file)
    return _write_one_series_again(project)


def _list_versions(project: Project) -> list[VersionId]:
    if not project.has_network(_NETWORK):
        return []
    return [version.version_id for version in project.list_versions(_NETWORK)]


def _import_network(warehouse: Warehouse, file: Path) -> None:
    reader = get_network_file_reader(get_network_file_formats(), _FRAMEWORK, file.suffix)
    model = Network.import_network(_FRAMEWORK, reader.read(file), name=_NETWORK).model
    model.project_name = _PROJECT
    warehouse.networks.add(model, "import")


def _write_one_series_again(project: Project) -> VersionId:
    """Save one series with new numbers, so the import's version is no longer the current
    one and a read of it extracts its files out of git.

    The version id answered is the import's.
    """
    older = project.get_network_record(_NETWORK).version.version_id
    held = _find_shortest_series(project)
    item = SeriesItem(
        _find_url_token(project, held.identity.component_type),
        held.identity.attribute,
        held.identity.component_name,
    )
    body = json.dumps({"values": [0.5] * held.length}).encode("utf-8")
    project.write_series(_NETWORK, [body], title="edit", item=item)
    return older


def _find_shortest_series(project: Project) -> HeldSeries:
    """The shortest series of the whole network, so the save that makes the older version
    writes as little as it can."""
    index = project.get_series_index(_NETWORK)
    return min(index.series, key=lambda series: (series.length, tuple(series.identity)))


# ---------------------------------------------------------------- the anchor


def _measure_anchor(
    project: Project, older: VersionId, arguments: argparse.Namespace
) -> list[dict[str, Any]]:
    """Each query through ``Project.read_series``, reading the older version, so each one
    extracts out of git."""
    token = _find_url_token(project, arguments.component_type)
    name = _find_longest_name(project, token, arguments.attribute)
    return [
        _measure_one_anchor(project, older, token, arguments.attribute, name, query)
        for query in _QUERIES
    ]


def _measure_one_anchor(
    project: Project,
    older: VersionId,
    token: str,
    attribute: str,
    name: str,
    query: Query,
) -> dict[str, Any]:
    names = (name,) if query.reads_one_series else ()
    read = _build_anchor_read(project, older, token, attribute, names, query)
    with _count_extractions() as counted:
        started = time.perf_counter()
        read().discard()
        seconds = time.perf_counter() - started
    return {"query": query.name, "seconds": seconds, **counted}


def _build_anchor_read(
    project: Project,
    older: VersionId,
    token: str,
    attribute: str,
    names: tuple[str, ...],
    query: Query,
) -> Callable[[], Any]:
    limit = None if query.stop is None else query.stop - query.start
    return lambda: project.read_series(
        _NETWORK,
        version_id=older,
        url_tokens=(token,),
        attributes=(attribute,),
        component_names=names,
        offset=query.start,
        limit=limit,
    )


@contextmanager
def _count_extractions() -> Iterator[dict[str, int]]:
    """Every file ``extract_blobs`` writes while the block runs, and the bytes it wrote."""
    counted = {"files": 0, "bytes": 0}
    extract = _git.extract_blobs

    def counting(root: Path, commit_sha: str, destinations: Any) -> None:
        extract(root, commit_sha, destinations)
        counted["files"] += len(destinations)
        counted["bytes"] += sum(path.stat().st_size for path in destinations.values())

    _git.extract_blobs = counting
    try:
        yield counted
    finally:
        _git.extract_blobs = extract


def _find_url_token(project: Project, component_type: str) -> str:
    framework_name = project.get_network_record(_NETWORK).framework_name
    spellings = ComponentTypeSpellings.build_for_framework(framework_name)
    return spellings.get_declared_type(component_type).url_token


def _find_longest_name(project: Project, token: str, attribute: str) -> str:
    index = project.get_series_index(_NETWORK, url_tokens=(token,), attributes=(attribute,))
    longest = max(index.series, key=lambda series: (series.length, tuple(series.identity)))
    return longest.identity.component_name


# ---------------------------------------------------------------- the layouts


def _find_partition(root: Path, component_type: str, attribute: str) -> Partition:
    """The stored files of one partition of the current version, read off the JSON mirror
    that the git warehouse keeps beside its repository."""
    pattern = f"series-*/component_type={component_type}/attribute={attribute}/*.parquet"
    files = sorted((root / "projects").rglob(pattern))
    if not files:
        raise SystemExit(f"no stored files for {component_type}.{attribute} under {root}")
    lengths = _read_series_lengths(files)
    return Partition(files, component_type, attribute, lengths, max(lengths.values()))


def _read_series_lengths(files: Sequence[Path]) -> dict[str, int]:
    with _open_connection() as connection:
        found = connection.execute(
            f"SELECT component_name, count(*) FROM read_parquet({_encode_files(files)}) "
            "GROUP BY component_name"
        ).fetchall()
    return {str(name): int(count) for name, count in found}


def _write_layouts(
    partition: Partition, destination: Path, layouts: Sequence[Layout]
) -> list[WrittenLayout]:
    return [_write_one_layout(partition, destination / layout.name, layout) for layout in layouts]


def _write_one_layout(partition: Partition, root: Path, layout: Layout) -> WrittenLayout:
    shutil.rmtree(root, ignore_errors=True)
    root.mkdir(parents=True)
    write_seconds = _write_layout_files(partition, root / _SERIES_DIRECTORY, layout)
    relatives = _list_relatives(root)
    commit_seconds, commit_sha = _commit_layout(root)
    return WrittenLayout(
        layout=layout,
        root=root,
        commit_sha=commit_sha,
        relatives=relatives,
        write_seconds=write_seconds,
        commit_seconds=commit_seconds,
        stored_bytes=sum((root / relative).stat().st_size for relative in relatives),
        git_bytes=_read_tree_bytes(root / ".git" / "objects"),
    )


def _write_layout_files(partition: Partition, series: Path, layout: Layout) -> float:
    with _open_connection() as connection:
        _create_group_table(connection, partition, layout)
        query = _build_layout_query(partition, layout)
        started = time.perf_counter()
        connection.execute(
            f"COPY ({query}) TO {_encode(series.as_posix())} "
            f"({STORED_PARQUET_OPTIONS}, PARTITION_BY ({_build_partition_by(layout)}), "
            "OVERWRITE_OR_IGNORE)"
        )
        return time.perf_counter() - started


def _build_partition_by(layout: Layout) -> str:
    return ", ".join(["component_type", "attribute", *layout.partition_columns])


def _build_layout_query(partition: Partition, layout: Layout) -> str:
    columns = [
        f"{_encode(partition.component_type)} AS component_type",
        "stored.component_name",
        f"{_encode(partition.attribute)} AS attribute",
        "stored.timestep_index",
        "stored.value",
    ]
    columns += _build_layout_columns(layout)
    order = " ORDER BY stored.timestep_index" if layout.orders_by_timestep else ""
    return (
        f"SELECT {', '.join(columns)} FROM read_parquet({_encode_files(partition.files)}) "
        "AS stored LEFT JOIN series_groups AS planned "
        "ON stored.component_name = planned.component_name" + order
    )


def _build_layout_columns(layout: Layout) -> list[str]:
    columns = ["planned.series_group"] if layout.is_grouped else []
    if layout.block_timesteps:
        columns.append(f"stored.timestep_index // {layout.block_timesteps} AS time_block")
    return columns


def _create_group_table(
    connection: duckdb.DuckDBPyConnection, partition: Partition, layout: Layout
) -> None:
    """The group each component hashes to, under the count ``_series_files`` gives this
    partition, so the ``current`` layout is split as the shipped writer splits it."""
    count = _calculate_group_count(partition) if layout.is_grouped else 1
    connection.execute("CREATE TABLE series_groups (component_name VARCHAR, series_group INTEGER)")
    connection.executemany(
        "INSERT INTO series_groups VALUES (?, ?)",
        [[name, _series_files.calculate_group(name, count)] for name in partition.lengths],
    )


def _calculate_group_count(partition: Partition) -> int:
    return _series_files.calculate_group_count(
        len(partition.lengths), sum(partition.lengths.values())
    )


def _commit_layout(root: Path) -> tuple[float, str]:
    started = time.perf_counter()
    _run_git(root, ["init", "--quiet", "--initial-branch", "main"])
    _run_git(root, ["add", "--all"])
    _run_git(
        root, ["-c", "user.name=bench", "-c", "user.email=b@b", "commit", "--quiet", "-m", "l"]
    )
    seconds = time.perf_counter() - started
    return seconds, _run_git(root, ["rev-parse", "HEAD"]).strip()


def _run_git(root: Path, arguments: Sequence[str]) -> str:
    command = _git._build_git_command(list(arguments))  # noqa: SLF001
    return subprocess.run(command, cwd=root, check=True, capture_output=True, text=True).stdout


def _list_relatives(root: Path) -> list[str]:
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*.parquet"))


def _read_tree_bytes(folder: Path) -> int:
    return sum(path.stat().st_size for path in folder.rglob("*") if path.is_file())


# ---------------------------------------------------------------- the harness


def _measure_readings(written: WrittenLayout, partition: Partition, repeats: int) -> list[Reading]:
    return [_measure_one_reading(written, partition, query, repeats) for query in _QUERIES]


def _measure_one_reading(
    written: WrittenLayout, partition: Partition, query: Query, repeats: int
) -> Reading:
    names = _build_wanted_names(partition, query)
    relatives = _narrow_relatives(written, partition, query, names)
    run = partial(_run_one_reading, written, partition, query, names, relatives)
    measured = [run() for _ in range(repeats + _WARM_UP_RUNS)]
    return _build_reading(query, len(relatives), measured[_WARM_UP_RUNS:])


def _build_reading(query: Query, files: int, kept: Sequence[dict[str, Any]]) -> Reading:
    """The counts come from the first kept run and the times from the median of them
    all, because every run of one query reads the same files."""
    return Reading(
        query=query,
        files=files,
        read_bytes=kept[0]["bytes"],
        row_groups=kept[0]["row_groups"],
        row_groups_read=kept[0]["row_groups_read"],
        extract_seconds=_median(kept, "extract"),
        setup_seconds=_median(kept, "setup"),
        validate_seconds=_median(kept, "validate"),
        scan_seconds=_median(kept, "scan"),
    )


def _median(measured: Sequence[dict[str, Any]], key: str) -> float:
    return statistics.median(float(one[key]) for one in measured)


def _run_one_reading(
    written: WrittenLayout,
    partition: Partition,
    query: Query,
    names: Sequence[str],
    relatives: Sequence[str],
) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as folder:
        scratch = Path(folder)
        extract_seconds = _extract_relatives(written, scratch, relatives)
        files = [scratch / relative for relative in relatives]
        with _open_connection() as connection:
            timed = _time_one_query(connection, files, scratch, names, query)
        return {
            "extract": extract_seconds,
            **timed,
            "bytes": sum(file.stat().st_size for file in files),
            **_count_row_groups(files, query, partition),
        }


def _time_one_query(
    connection: duckdb.DuckDBPyConnection,
    files: Sequence[Path],
    scratch: Path,
    names: Sequence[str],
    query: Query,
) -> dict[str, float]:
    """The table of wanted names is timed on its own, because its cost follows the number
    of series alone: it is the same for every layout, and it hides what the files do."""
    setup = _measure_seconds(lambda: _create_wanted_table(connection, names))
    validate = _measure_seconds(lambda: _validate_held_window(connection, files, query))
    scan = _measure_seconds(lambda: _scan_window(connection, files, scratch, query))
    return {"setup": setup, "validate": validate, "scan": scan}


def _extract_relatives(written: WrittenLayout, scratch: Path, relatives: Sequence[str]) -> float:
    destinations = {relative: scratch / relative for relative in relatives}
    started = time.perf_counter()
    _git.extract_blobs(written.root, written.commit_sha, destinations)
    return time.perf_counter() - started


def _build_wanted_names(partition: Partition, query: Query) -> list[str]:
    return [partition.build_one_name()] if query.reads_one_series else sorted(partition.lengths)


def _narrow_relatives(
    written: WrittenLayout, partition: Partition, query: Query, names: Sequence[str]
) -> list[str]:
    """The files of this layout that can hold a wanted series inside the window. A layout
    with no time block keeps every file of the wanted groups, whatever the window."""
    groups = _build_wanted_groups(partition, written.layout, names)
    blocks = _build_wanted_blocks(written.layout, partition, query)
    return [relative for relative in written.relatives if _is_wanted_file(relative, groups, blocks)]


def _build_wanted_groups(
    partition: Partition, layout: Layout, names: Sequence[str]
) -> set[int] | None:
    if not layout.is_grouped:
        return None
    count = _calculate_group_count(partition)
    return {_series_files.calculate_group(name, count) for name in names}


def _build_wanted_blocks(layout: Layout, partition: Partition, query: Query) -> set[int] | None:
    if not layout.block_timesteps:
        return None
    stop = partition.timestep_count if query.stop is None else query.stop
    return set(
        range(query.start // layout.block_timesteps, (stop - 1) // layout.block_timesteps + 1)
    )


def _is_wanted_file(relative: str, groups: set[int] | None, blocks: set[int] | None) -> bool:
    found = _parse_hive_values(relative)
    if groups is not None and int(found["series_group"]) not in groups:
        return False
    return blocks is None or int(found["time_block"]) in blocks


def _parse_hive_values(relative: str) -> dict[str, str]:
    pairs = (segment.split("=", 1) for segment in relative.split("/") if "=" in segment)
    return {key: value for key, value in pairs}


def _validate_held_window(
    connection: duckdb.DuckDBPyConnection, files: Sequence[Path], query: Query
) -> None:
    """The windowed form of ``StoredSeries.list_short_partitions``: whether the narrowed
    files hold every timestep of the window for each wanted series.

    The shipped check asks for each series' whole length, which no file narrowed by time
    can give, so a layout that narrows by time needs this form instead.
    """
    connection.execute(
        "SELECT component_name, count(DISTINCT timestep_index) "
        f"FROM read_parquet({_encode_files(files)}, hive_partitioning=true) "
        "SEMI JOIN wanted_series USING (component_name)"
        + _build_window_clause(query)
        + " GROUP BY component_name"
    ).fetchall()


def _scan_window(
    connection: duckdb.DuckDBPyConnection, files: Sequence[Path], scratch: Path, query: Query
) -> None:
    """The staging copy a read makes: the wanted series' rows inside the window, written
    to one parquet object, as ``write_selected_series`` writes it."""
    rows = (
        "SELECT component_type, component_name, attribute, timestep_index, value "
        f"FROM read_parquet({_encode_files(files)}, hive_partitioning=true) "
        "SEMI JOIN wanted_series USING (component_name)" + _build_window_clause(query)
    )
    target = scratch / "staged.parquet"
    connection.execute(f"COPY ({rows}) TO {_encode(target.as_posix())} (FORMAT PARQUET)")
    target.unlink()


def _create_wanted_table(connection: duckdb.DuckDBPyConnection, names: Sequence[str]) -> None:
    connection.execute("CREATE OR REPLACE TABLE wanted_series (component_name VARCHAR)")
    connection.executemany("INSERT INTO wanted_series VALUES (?)", [[name] for name in names])


def _build_window_clause(query: Query) -> str:
    bounds = [f"timestep_index >= {query.start}"] if query.start else []
    if query.stop is not None:
        bounds.append(f"timestep_index < {query.stop}")
    return (" WHERE " + " AND ".join(bounds)) if bounds else ""


def _count_row_groups(files: Sequence[Path], query: Query, partition: Partition) -> dict[str, int]:
    """Every row group of the extracted files, and the ones whose own lowest and highest
    timestep overlap the window, which are the ones a scan cannot skip."""
    if not files:
        return {"row_groups": 0, "row_groups_read": 0}
    stop = partition.timestep_count if query.stop is None else query.stop
    with _open_connection() as connection:
        found = connection.execute(
            "SELECT count(*), count(*) FILTER (WHERE "
            f"CAST(stats_min AS BIGINT) < {stop} AND CAST(stats_max AS BIGINT) >= {query.start}) "
            f"FROM parquet_metadata({_encode_files(files)}) "
            "WHERE path_in_schema = 'timestep_index'"
        ).fetchall()
    return {"row_groups": int(found[0][0]), "row_groups_read": int(found[0][1])}


# ---------------------------------------------------------------- the edit


def _measure_edit(written: WrittenLayout, partition: Partition) -> Edit:
    """One series saved again: every file of this layout that holds it, written out once
    more with that series' rows replaced."""
    name = partition.build_one_name()
    relatives = _narrow_relatives(written, partition, _QUERIES[2], [name])
    files = [written.root / relative for relative in relatives]
    with tempfile.TemporaryDirectory() as folder:
        seconds = _measure_seconds(lambda: _write_files_again(files, Path(folder), name))
        written_bytes = _read_tree_bytes(Path(folder))
    return Edit(len(files), written_bytes, seconds)


def _write_files_again(files: Sequence[Path], scratch: Path, name: str) -> None:
    with _open_connection() as connection:
        for position, file in enumerate(files):
            _write_one_file_again(connection, file, scratch / f"{position}.parquet", name)


def _write_one_file_again(
    connection: duckdb.DuckDBPyConnection, file: Path, target: Path, name: str
) -> None:
    rows = (
        "SELECT component_name, timestep_index, "
        f"CASE WHEN component_name = {_encode(name)} THEN value * 2 ELSE value END AS value "
        f"FROM read_parquet({_encode(file.as_posix())})"
    )
    connection.execute(f"COPY ({rows}) TO {_encode(target.as_posix())} ({STORED_PARQUET_OPTIONS})")


# ---------------------------------------------------------------- the report


def _build_report(
    arguments: argparse.Namespace,
    partition: Partition,
    anchor: Sequence[dict[str, Any]],
    written: Sequence[WrittenLayout],
    root: Path,
) -> str:
    readings = {
        one.layout.name: _measure_readings(one, partition, arguments.repeats) for one in written
    }
    edits = {one.layout.name: _measure_edit(one, partition) for one in written}
    return "\n\n".join(
        [
            _build_heading(arguments, partition, root),
            "## The anchor: the shipped read of an older version",
            _build_anchor_table(anchor),
            "## What each layout costs to write",
            _build_write_table(written),
            "## What each layout costs to read",
            *_build_reading_tables(written, readings),
            "## What one series' save costs",
            _build_edit_table(written, edits),
        ]
    )


def _build_heading(arguments: argparse.Namespace, partition: Partition, root: Path) -> str:
    load = ", ".join(f"{one:.2f}" for one in os.getloadavg())
    return (
        f"# Series layouts on `{arguments.file.name}`\n\n"
        f"Partition `{partition.component_type}.{partition.attribute}`: "
        f"{len(partition.lengths)} series, {partition.timestep_count} timesteps, "
        f"{len(partition.files)} stored files, {_build_bytes_text(partition.stored_bytes)}.\n"
        f"Repeats: {arguments.repeats}. Load average: {load}. Root: `{root}`."
    )


def _build_anchor_table(anchor: Sequence[dict[str, Any]]) -> str:
    rows = [
        f"| {one['query']} | {one['files']} | {_build_bytes_text(one['bytes'])} "
        f"| {one['seconds']:.3f} |"
        for one in anchor
    ]
    return "\n".join(
        ["| Read | Files extracted | Bytes extracted | Seconds |", "| --- | --- | --- | --- |"]
        + rows
    )


def _build_write_table(written: Sequence[WrittenLayout]) -> str:
    rows = [
        f"| {one.layout.name} | {len(one.relatives)} | {_build_bytes_text(one.stored_bytes)} "
        f"| {_build_bytes_text(one.git_bytes)} | {one.write_seconds:.2f} "
        f"| {one.commit_seconds:.2f} |"
        for one in written
    ]
    return "\n".join(
        [
            "| Layout | Files | Stored bytes | Git objects | Write s | Commit s |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        + rows
    )


def _build_reading_tables(
    written: Sequence[WrittenLayout], readings: dict[str, list[Reading]]
) -> list[str]:
    return [
        _build_reading_table(query, written, readings, position)
        for position, query in enumerate(_QUERIES)
    ]


def _build_reading_table(
    query: Query,
    written: Sequence[WrittenLayout],
    readings: dict[str, list[Reading]],
    position: int,
) -> str:
    rows = [
        _build_reading_row(one.layout.name, readings[one.layout.name][position]) for one in written
    ]
    return "\n".join(
        [
            f"### {query.name}",
            "",
            "| Layout | Files | Bytes | Row groups read | Extract s | Names s "
            "| Validate s | Scan s | Total s |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
        + rows
    )


def _build_reading_row(name: str, reading: Reading) -> str:
    return (
        f"| {name} | {reading.files} | {_build_bytes_text(reading.read_bytes)} "
        f"| {reading.row_groups_read} of {reading.row_groups} "
        f"| {reading.extract_seconds:.3f} | {reading.setup_seconds:.3f} "
        f"| {reading.validate_seconds:.3f} "
        f"| {reading.scan_seconds:.3f} | {reading.total_seconds:.3f} |"
    )


def _build_edit_table(written: Sequence[WrittenLayout], edits: dict[str, Edit]) -> str:
    rows = [
        f"| {one.layout.name} | {edits[one.layout.name].files} "
        f"| {_build_bytes_text(edits[one.layout.name].written_bytes)} "
        f"| {edits[one.layout.name].seconds:.3f} |"
        for one in written
    ]
    return "\n".join(
        ["| Layout | Files rewritten | Bytes written | Seconds |", "| --- | --- | --- | --- |"]
        + rows
    )


def _build_bytes_text(count: int) -> str:
    if count >= 1024 * 1024:
        return f"{count / (1024 * 1024):.1f} MB"
    return f"{count / 1024:.0f} KB"


# ---------------------------------------------------------------- the plumbing


@contextmanager
def _open_connection() -> Iterator[duckdb.DuckDBPyConnection]:
    connection = duckdb.connect()
    try:
        connection.execute(f"SET partitioned_write_flush_threshold = {_PARTITION_FLUSH_ROWS}")
        connection.execute("SET partitioned_write_max_open_files = 4096")
        yield connection
    finally:
        connection.close()


def _measure_seconds(work: Callable[[], Any]) -> float:
    started = time.perf_counter()
    work()
    return time.perf_counter() - started


def _encode(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _encode_files(files: Sequence[Path]) -> str:
    return "[" + ", ".join(_encode(file.as_posix()) for file in files) + "]"


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
