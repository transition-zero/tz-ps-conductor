"""Time a sheet-sized series save on the git warehouse, at several file size targets.

Usage:

- ``measure_series_save.py report <file> [--targets 32,8,6,4,1] [--generators 1,5,23,200]``
  runs ``run`` for each target in a child process of its own, and prints one Markdown
  report.
- ``measure_series_save.py run <file> --target-megabytes M`` imports the file, saves each
  sheet, reads the six reads, and prints one JSON object.

The target is ``_series_files.TARGET_FILE_BYTES``, the size a group is aimed at, which
decides how many groups a partition is split into and so how much a save rewrites. A
child sets it before the import, because a partition is split at import.

``--import-megabytes`` imports under one target and saves under another, which measures
the first save after a release changes the target: the stored group count is then not the
count the new target asks for, so that save carries nothing.

Each save sends whole series, as the Import a sheet dialog does, and changes
``--changed-values`` of each. Each time here is the library's, not an HTTP request's: it
leaves out the HTTP layer. Each save is timed once, so a difference of a few hundred
milliseconds between two targets says more about the machine's load than about the files.

One MB is 1,048,576 bytes everywhere in this script, as in ``TARGET_FILE_BYTES``. A file
the save wrote with the bytes it already held is not in the written count, because a tree
diff sees the blob and not the write.
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from tz_ps_datawarehouse import (
    StorageConfig,
    Warehouse,
    WarehouseDependencies,
    WarehouseKind,
    build_persistence,
)
from tz_ps_datawarehouse.adapters.outbound import _series_files
from tz_ps_models import ProjectModel, SeriesIndex, ValueQuery

from tz_ps_conductor.dependencies import build_object_store, get_network_file_formats
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_file_formats import get_network_file_reader
from tz_ps_conductor.project import Project
from tz_ps_conductor.series_patch import SeriesStagingSpace

_FRAMEWORK = "pypsa"
_PROJECT = "acme"
_NETWORK = "measured"


@dataclass(frozen=True)
class SeriesSelection:
    url_token: str
    attribute: str
    chart_expression: str


_GENERATORS = SeriesSelection("generators", "p_max_pu", "sum(Generator.p_nom * Generator.p_max_pu)")
_LOADS = SeriesSelection("loads", "p_set", "sum(Load.p_set)")
_DEFAULT_TARGET_MEGABYTES = (32, 8, 6, 4, 1)
_DEFAULT_GENERATOR_COUNTS = (1, 5, 23, 200)
_DEFAULT_CHANGED_VALUES = 3
_DEFAULT_READ_REPEATS = 3
_MEGABYTE = 1024 * 1024
_CURRENT_REFS = "refs/tz-ps-warehouse/networks/**/current"
_PARTITION = re.compile(r"(component_type=[^/]+/attribute=[^/]+)/([^/]+\.parquet)$")
_READ_NAMES = (
    "one_series",
    "series_index",
    "chart_query",
    "older_version",
    "one_load_series",
    "load_chart_query",
)


@dataclass(frozen=True)
class Save:
    generators: int
    values_asked_to_change: int
    series_written: int
    seconds: float
    store_growth_bytes: int
    parquet_files_rewritten: int
    parquet_bytes_rewritten: int


@dataclass(frozen=True)
class Partition:
    name: str
    groups: int
    files: int
    bytes: int


def main() -> None:
    arguments = _build_parser().parse_args()
    if arguments.command == "report":
        print(build_report(arguments))
        return
    print(json.dumps(_measure(arguments), indent=2))


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    report = commands.add_parser("report")
    report.add_argument("file", type=Path)
    report.add_argument(
        "--targets", default=",".join(str(target) for target in _DEFAULT_TARGET_MEGABYTES)
    )
    _add_shared_arguments(report)
    run = commands.add_parser("run")
    run.add_argument("file", type=Path)
    run.add_argument("--target-megabytes", type=float, required=True)
    _add_shared_arguments(run)
    return parser


def _add_shared_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--generators", default=",".join(str(count) for count in _DEFAULT_GENERATOR_COUNTS)
    )
    parser.add_argument("--changed-values", type=int, default=_DEFAULT_CHANGED_VALUES)
    parser.add_argument("--read-repeats", type=int, default=_DEFAULT_READ_REPEATS)
    parser.add_argument("--import-megabytes", type=float, default=None)


def build_report(arguments: argparse.Namespace) -> str:
    measured = {}
    for target in _parse_targets(arguments.targets):
        found = _measure_in_child(arguments, target)
        measured[_spell_target(found)] = found
    return "\n\n".join(
        [
            _build_partition_table(
                measured, "partitions_after_import", "The partitions the import wrote"
            ),
            _build_partition_table(
                measured, "partitions_after_saves", "The partitions after every save"
            ),
            _build_save_table(measured),
            _build_read_table(measured),
            _build_store_table(measured),
            _build_answer_table(measured),
        ]
    )


def _parse_targets(given: str) -> tuple[float, ...]:
    return tuple(float(target) for target in given.split(",") if target)


def _parse_counts(given: str) -> tuple[int, ...]:
    return tuple(int(count) for count in given.split(",") if count)


def _spell_megabytes(count: float) -> str:
    return f"{count:g} MB"


def _spell_target(found: dict[str, Any]) -> str:
    target = _spell_megabytes(found["target_megabytes"])
    imported = found["import_megabytes"]
    if imported == found["target_megabytes"]:
        return target
    return f"{_spell_megabytes(imported)} to {target}"


def _measure_in_child(arguments: argparse.Namespace, target: float) -> dict[str, Any]:
    command = [
        sys.executable,
        str(Path(__file__).resolve()),
        "run",
        str(arguments.file),
        "--target-megabytes",
        str(target),
        "--generators",
        arguments.generators,
        "--changed-values",
        str(arguments.changed_values),
        "--read-repeats",
        str(arguments.read_repeats),
    ]
    if arguments.import_megabytes is not None:
        command += ["--import-megabytes", str(arguments.import_megabytes)]
    finished = subprocess.run(command, capture_output=True, text=True, check=False)
    if finished.returncode != 0:
        raise RuntimeError(
            f"{_spell_megabytes(target)} failed: {finished.stdout}\n{finished.stderr}"
        )
    # Each child's own numbers reach the standard error stream, so a later failure keeps them.
    sys.stderr.write(finished.stdout)
    return dict(json.loads(finished.stdout))


def _build_partition_table(measured: dict[str, dict[str, Any]], key: str, title: str) -> str:
    rows = [
        "| Target | Partition | Groups | Files | Size | Mean file |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        for partition in found[key]:
            mean = partition["bytes"] / max(1, partition["files"])
            rows.append(
                f"| {label} | `{partition['name']}` | {partition['groups']} "
                f"| {partition['files']} "
                f"| {_spell_bytes(partition['bytes'])} | {_spell_bytes(int(mean))} |"
            )
    return f"## {title}\n\n" + "\n".join(rows)


def _build_save_table(measured: dict[str, dict[str, Any]]) -> str:
    rows = [
        "| Target | Generators | Values asked to change | Series written | Time "
        "| Partition files written | Bytes written | Store growth |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        for save in found["saves"]:
            rows.append(
                f"| {label} | {save['generators']} | {save['values_asked_to_change']} "
                f"| {save['series_written']} "
                f"| {save['seconds']:.2f} s | {save['parquet_files_rewritten']} "
                f"| {_spell_bytes(save['parquet_bytes_rewritten'])} "
                f"| {_spell_bytes(save['store_growth_bytes'])} |"
            )
    return "## Each save\n\n" + "\n".join(rows)


def _build_read_table(measured: dict[str, dict[str, Any]]) -> str:
    header = "| Read | " + " | ".join(measured) + " |"
    rows = [header, "| --- " * (len(measured) + 1) + "|"]
    for name in _READ_NAMES:
        cells = " | ".join(_spell_read(found["reads"][name]) for found in measured.values())
        rows.append(f"| {name} | {cells} |")
    return "## The six reads\n\n" + "\n".join(rows)


def _build_store_table(measured: dict[str, dict[str, Any]]) -> str:
    rows = [
        "| Target | Import | Store after the import | Store after every save "
        "| The saves grew it by |",
        "| --- | --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        grown = found["store_after_saves_bytes"] - found["store_after_import_bytes"]
        rows.append(
            f"| {label} | {found['import_seconds']:.1f} s "
            f"| {_spell_bytes(found['store_after_import_bytes'])} "
            f"| {_spell_bytes(found['store_after_saves_bytes'])} "
            f"| {_spell_bytes(grown)} |"
        )
    return "## The import and the git store\n\n" + "\n".join(rows)


def _build_answer_table(measured: dict[str, dict[str, Any]]) -> str:
    rows = [
        "| Target | The chart's number | Values held | Series held |",
        "| --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        rows.append(
            f"| {label} | {found['chart_number']} | {found['values_held']} "
            f"| {found['generators_holding_the_series']} |"
        )
    return "## What each target answers\n\n" + "\n".join(rows)


def _spell_read(read: dict[str, Any]) -> str:
    if read["error"] is not None:
        return str(read["error"])
    return f"{read['seconds']:.2f} s"


def _spell_bytes(count: int) -> str:
    return f"{count / _MEGABYTE:.1f} MB"


def _measure(arguments: argparse.Namespace) -> dict[str, Any]:
    imported_at = _read_import_megabytes(arguments)
    counts = _parse_counts(arguments.generators)
    with _open_project() as (project, warehouse, root):
        imported = _measure_import(warehouse, root, arguments.file, imported_at)
        _series_files.TARGET_FILE_BYTES = int(arguments.target_megabytes * _MEGABYTE)
        names = _list_names(project, _GENERATORS)
        saves = _measure_saves(project, root, names, counts, arguments.changed_values)
        return {
            "target_megabytes": arguments.target_megabytes,
            "import_megabytes": imported_at,
            **imported,
            "saves": [vars(save) for save in saves],
            "partitions_after_saves": [vars(found) for found in _list_partitions(root)],
            "store_after_saves_bytes": _calculate_store_bytes(root),
            **_read_answers(project, names),
            "reads": _measure_reads(project, names, arguments.read_repeats),
        }


def _measure_import(
    warehouse: Warehouse, root: Path, file: Path, megabytes: float
) -> dict[str, Any]:
    _series_files.TARGET_FILE_BYTES = int(megabytes * _MEGABYTE)
    seconds = _time(lambda: _import_network(warehouse, file))
    return {
        "import_seconds": seconds,
        "store_after_import_bytes": _calculate_store_bytes(root),
        "partitions_after_import": [vars(found) for found in _list_partitions(root)],
    }


def _read_answers(project: Project, names: Sequence[str]) -> dict[str, Any]:
    return {
        "generators_holding_the_series": len(names),
        "chart_number": _read_chart_number_or_reason(project, _GENERATORS),
        "values_held": _calculate_values_held(project, _GENERATORS),
    }


def _read_chart_number_or_reason(project: Project, address: SeriesSelection) -> float | str:
    """A refusal here leaves its reason in the report, so it does not cost the whole run."""
    try:
        return _read_chart_number(project, address)
    except Exception as refusal:
        return _spell_refusal(refusal)


def _read_import_megabytes(arguments: argparse.Namespace) -> float:
    given = arguments.import_megabytes
    return float(arguments.target_megabytes if given is None else given)


def _read_chart_number(project: Project, address: SeriesSelection) -> float:
    """A smoke check over every file of the partition, and no proof that the values are the
    same: a sum reads the same number for two different sets of values."""
    answered = project.read_grouped_values(_NETWORK, _build_query(address))
    return float(answered.series[0].values[0] or 0.0)


def _calculate_values_held(project: Project, address: SeriesSelection) -> int:
    index = _read_index(project, address)
    return sum(series.length for series in index.series)


def _read_index(project: Project, address: SeriesSelection) -> SeriesIndex:
    return project.get_series_index(
        _NETWORK, url_tokens=(address.url_token,), attributes=(address.attribute,)
    )


@contextmanager
def _open_project() -> Iterator[tuple[Project, Warehouse, Path]]:
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        storage = StorageConfig(warehouse_kind=WarehouseKind.GIT, root_path=str(root))
        persistence = build_persistence(
            WarehouseDependencies(storage=storage, object_store=build_object_store(storage))
        )
        try:
            warehouse = persistence.warehouse
            warehouse.projects.create(ProjectModel(name=_PROJECT))
            staging = SeriesStagingSpace(build_object_store(storage), storage.duckdb_limits)
            factory = Project.build_factory(warehouse, staging, threading.Lock())
            yield factory.get(_PROJECT), warehouse, root
        finally:
            persistence.stop()


def _import_network(warehouse: Warehouse, file: Path) -> None:
    reader = get_network_file_reader(get_network_file_formats(), _FRAMEWORK, file.suffix)
    model = Network.import_network(_FRAMEWORK, reader.read(file), name=_NETWORK).model
    model.project_name = _PROJECT
    warehouse.networks.add(model, "import")


def _list_names(project: Project, address: SeriesSelection) -> tuple[str, ...]:
    index = _read_index(project, address)
    return tuple(sorted(series.identity.component_name for series in index.series))


def _measure_saves(
    project: Project,
    root: Path,
    names: Sequence[str],
    counts: Sequence[int],
    changed_values: int,
) -> list[Save]:
    saves = []
    for position, count in enumerate(counts):
        chosen = names[:count]
        body = _build_body(project, chosen, changed_values, position)
        saves.append(_measure_one_save(project, root, body, len(chosen), changed_values))
    return saves


def _build_body(
    project: Project, names: Sequence[str], changed_values: int, position: int
) -> bytes:
    held = _read_values(project, names)
    for values in held.values():
        for index in range(min(changed_values, len(values))):
            values[index] = 0.1 + 0.01 * position + 0.001 * index
    return json.dumps({_GENERATORS.url_token: {_GENERATORS.attribute: held}}).encode("utf-8")


def _read_values(project: Project, names: Sequence[str]) -> dict[str, list[float]]:
    read = project.read_series(
        _NETWORK,
        url_tokens=(_GENERATORS.url_token,),
        attributes=(_GENERATORS.attribute,),
        component_names=names,
    )
    body = json.loads(b"".join(read.iterate_json()))
    series = body["series"][_GENERATORS.url_token][_GENERATORS.attribute]
    return {name: list(series[name]) for name in names}


def _measure_one_save(
    project: Project, root: Path, body: bytes, count: int, changed_values: int
) -> Save:
    before_commit = _read_current_commit(root)
    before_bytes = _calculate_store_bytes(root)
    written: list[int] = []
    seconds = _time(lambda: written.append(_write_sheet(project, body)))
    after_commit = _read_current_commit(root)
    rewritten = _list_written_files(root, before_commit, after_commit)
    sizes = _read_blob_sizes(root, after_commit)
    return Save(
        generators=count,
        values_asked_to_change=count * changed_values,
        series_written=written[0],
        seconds=seconds,
        store_growth_bytes=_calculate_store_bytes(root) - before_bytes,
        parquet_files_rewritten=len(rewritten),
        parquet_bytes_rewritten=sum(sizes.get(path, 0) for path in rewritten),
    )


def _write_sheet(project: Project, body: bytes) -> int:
    summary = project.write_series(_NETWORK, [body], title="sheet")
    return len(summary.changed)


def _measure_reads(
    project: Project, names: Sequence[str], repeats: int
) -> dict[str, dict[str, Any]]:
    reads = _build_reads(project, names)
    return {read_name: _time_or_report(read, repeats) for read_name, read in reads.items()}


def _build_reads(project: Project, names: Sequence[str]) -> dict[str, Callable[[], Any]]:
    oldest = min(project.list_versions(_NETWORK), key=lambda version: version.version_number)
    loads = _list_names(project, _LOADS)
    return {
        "one_series": lambda: _read_one_series(project, _GENERATORS, names[0], None),
        "series_index": lambda: project.get_series_index(_NETWORK),
        "chart_query": lambda: _read_chart_number(project, _GENERATORS),
        "older_version": lambda: _read_one_series(
            project, _GENERATORS, names[0], oldest.version_id
        ),
        "one_load_series": lambda: _read_one_series(project, _LOADS, loads[0], None),
        "load_chart_query": lambda: _read_chart_number(project, _LOADS),
    }


def _read_one_series(project: Project, address: SeriesSelection, name: str, version_id: Any) -> int:
    read = project.read_series(
        _NETWORK,
        version_id=version_id,
        url_tokens=(address.url_token,),
        attributes=(address.attribute,),
        component_names=(name,),
    )
    return sum(len(chunk) for chunk in read.iterate_json())


def _build_query(address: SeriesSelection) -> ValueQuery:
    """A chart that groups by carrier reads the same files through the engine, where the
    cell limit refuses a year of hourly series for 8,623 generators whatever the files
    hold."""
    return ValueQuery(expression=address.chart_expression)


def _time(work: Callable[[], Any]) -> float:
    started = time.perf_counter()
    work()
    return time.perf_counter() - started


def _time_or_report(work: Callable[[], Any], repeats: int) -> dict[str, Any]:
    """A read that fails leaves its reason in the report, so one refusal does not cost the
    whole run."""
    times: list[float] = []
    for _ in range(repeats):
        started = time.perf_counter()
        try:
            work()
        except Exception as refusal:
            return {
                "seconds": time.perf_counter() - started,
                "error": _spell_refusal(refusal),
                "runs": times,
            }
        times.append(time.perf_counter() - started)
    return {"seconds": statistics.median(times), "error": None, "runs": times}


def _spell_refusal(refusal: Exception) -> str:
    return f"{type(refusal).__name__}: {refusal}"


def _list_partitions(root: Path) -> list[Partition]:
    held: dict[str, _Held] = {}
    for path, size in _read_blob_sizes(root, _read_current_commit(root)).items():
        matched = _PARTITION.search(path)
        if matched is not None:
            held.setdefault(matched.group(1), _Held()).add(size, matched.group(2))
    partitions = [found.build(name) for name, found in held.items()]
    return sorted(partitions, key=lambda partition: partition.bytes, reverse=True)


@dataclass
class _Held:
    files: int = 0
    bytes: int = 0
    groups: set[int] = field(default_factory=set)

    def add(self, size: int, file_name: str) -> None:
        self.files += 1
        self.bytes += size
        found = _series_files.find_group_file(file_name)
        if found is not None:
            self.groups.add(found.group)

    def build(self, name: str) -> Partition:
        return Partition(name, len(self.groups), self.files, self.bytes)


def _read_blob_sizes(root: Path, commit: str) -> dict[str, int]:
    output = _run_git(root, "ls-tree", "-r", "--long", commit)
    sizes = {}
    for line in output.splitlines():
        fields = line.split(maxsplit=4)
        if len(fields) == 5 and fields[1] == "blob":
            sizes[fields[4].strip()] = int(fields[3])
    return sizes


def _list_written_files(root: Path, before: str, after: str) -> list[str]:
    """The partition files the save added or changed. The network document changes at every
    save, whatever it changes, so it is not what this measures, and a deleted file is not a
    written one: a save can store a group as fewer files than the import did."""
    output = _run_git(
        root,
        "diff-tree",
        "-r",
        "--name-only",
        "--no-commit-id",
        "--diff-filter=AM",
        before,
        after,
    )
    found = (line.strip() for line in output.splitlines() if line.strip())
    return [path for path in found if _PARTITION.search(path) is not None]


def _read_current_commit(root: Path) -> str:
    """The one network's current ref, found by its shape: the segments of a ref name are
    the encoded project and network names, which this script does not spell."""
    output = _run_git(root, "for-each-ref", "--format=%(objectname)", _CURRENT_REFS)
    found = [line.strip() for line in output.splitlines() if line.strip()]
    if len(found) != 1:
        raise RuntimeError(f"expected one current ref, found {len(found)}")
    return found[0]


def _run_git(root: Path, *arguments: str) -> str:
    finished = subprocess.run(
        ["git", "-C", str(root), *arguments], capture_output=True, text=True, check=True
    )
    return finished.stdout


def _calculate_store_bytes(root: Path) -> int:
    return sum(path.stat().st_size for path in (root / ".git").rglob("*") if path.is_file())


if __name__ == "__main__":
    main()
