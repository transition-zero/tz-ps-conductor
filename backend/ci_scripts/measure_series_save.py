"""Time a sheet-sized series save on the git warehouse, at several file size targets.

Usage:

- ``measure_series_save.py report <file> [--targets 32,8,6,4,1] [--generators 1,5,23,200]``
  takes each target in turn, running ``run`` in a child process of its own and then
  ``digest`` in another on the non-versioned backend, and prints one Markdown report.
  ``--git-only`` leaves each second child out.
- ``measure_series_save.py run <file> --target-megabytes M`` imports the file, reads the
  six reads the import's layout answers, saves each sheet, reads the seven reads again,
  and prints one JSON object.
- ``measure_series_save.py digest <file> --target-megabytes M [--warehouse non_versioned]``
  imports the file, saves each sheet and prints a digest of every value the generator
  partition then holds. Two runs that print the same digest hold the same values for the
  same series in the same order.

The target is ``_series_files.TARGET_FILE_BYTES``, the size a group is aimed at, which
decides how many groups a partition is split into and so how much a save rewrites. A
child sets it before the import, because a partition is split at import.

``--import-megabytes`` imports under one target and saves under another, which measures
the first save after a release changes the target. A partition whose stored group count is
not the count the new target asks for is then rewritten whole.
``docs/specs/2026-12-06-smaller-series-files-design.md`` says which partitions carry.

Each save sends whole series, as the Import a sheet dialog does, and changes
``--changed-values`` of each. Each time here is the library's, not an HTTP request's: it
leaves out the HTTP layer. Each save is timed once, so a difference of a few hundred
milliseconds between two targets says more about the machine's load than about the files.

One MB is 1,048,576 bytes everywhere in this script, as in ``TARGET_FILE_BYTES``. The
save's file, group and byte counts come from a tree diff of the two commits, so a file the
save wrote with the bytes it already held is in none of them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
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
from typing import Any, TypeVar

from tz_ps_datawarehouse import (
    StorageConfig,
    Warehouse,
    WarehouseDependencies,
    WarehouseKind,
    build_persistence,
)
from tz_ps_datawarehouse.adapters.outbound import _series_files
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import (
    Aggregate,
    FilterCondition,
    FilterOperator,
    ProjectModel,
    SeriesIndex,
    ValueFilter,
    ValueQuery,
    VersionId,
)

from tz_ps_conductor.dependencies import build_object_store, get_network_file_formats
from tz_ps_conductor.errors import QueryTooLargeError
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
    chart_formula: str
    """What the chart draws for one component, which a chart read then sums."""


_GENERATORS = SeriesSelection("generators", "p_max_pu", "Generator.p_nom * Generator.p_max_pu")
_LOADS = SeriesSelection("loads", "p_set", "Load.p_set")
_DEFAULT_TARGET_MEGABYTES = (32, 8, 6, 4, 1)
_DEFAULT_GENERATOR_COUNTS = (1, 5, 23, 200)
_DEFAULT_CHANGED_VALUES = 3
_DEFAULT_READ_REPEATS = 3
_MEGABYTE = 1024 * 1024
_Number = TypeVar("_Number", int, float)
_DIGEST_BATCH = 200
"""How many series one read of the digest holds at once, which bounds its memory."""

_WAREHOUSE_NAMES = ("git", "non_versioned")

_CURRENT_REFS = "refs/tz-ps-warehouse/networks/**/current"
_PARTITION = re.compile(r"(component_type=[^/]+/attribute=[^/]+)/([^/]+\.parquet)$")
_READ_NAMES = (
    "one_series",
    "series_index",
    "chart_query",
    "grouped_chart_query",
    "older_version",
    "one_load_series",
    "load_chart_query",
)
_CARRIER = "carrier"


@dataclass(frozen=True)
class GroupedChart:
    carrier: str
    generator_count: int


@dataclass(frozen=True)
class ReadPlan:
    names: Sequence[str]
    repeats: int
    grouped_chart: GroupedChart | None


_READ_NAMES_AFTER_IMPORT = tuple(name for name in _READ_NAMES if name != "older_version")
"""The import leaves one version, so an older version is not there to read yet."""


@dataclass(frozen=True)
class Save:
    generators: int
    values_asked_to_change: int
    series_written: int
    seconds: float
    store_growth_bytes: int
    parquet_files_rewritten: int
    parquet_groups_rewritten: int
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
        print(build_report(run_measurements(arguments)))
        return
    if arguments.command == "digest":
        print(json.dumps(_measure_digest(arguments), indent=2))
        return
    print(json.dumps(_measure(arguments), indent=2))


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    report = commands.add_parser("report")
    report.add_argument("file", type=Path)
    report.add_argument("--targets", type=_parse_targets, default=_DEFAULT_TARGET_MEGABYTES)
    report.add_argument("--git-only", action="store_true")
    report.add_argument("--read-repeats", type=_parse_positive_int, default=_DEFAULT_READ_REPEATS)
    _add_sheet_arguments(report)
    run = commands.add_parser("run")
    run.add_argument("file", type=Path)
    run.add_argument("--target-megabytes", type=_parse_positive_float, required=True)
    run.add_argument("--read-repeats", type=_parse_positive_int, default=_DEFAULT_READ_REPEATS)
    _add_sheet_arguments(run)
    digest = commands.add_parser("digest")
    digest.add_argument("file", type=Path)
    digest.add_argument("--target-megabytes", type=_parse_positive_float, required=True)
    digest.add_argument("--warehouse", default="git", choices=_WAREHOUSE_NAMES)
    _add_sheet_arguments(digest)
    return parser


def _add_sheet_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--generators", type=_parse_counts, default=_DEFAULT_GENERATOR_COUNTS)
    parser.add_argument(
        "--changed-values", type=_parse_positive_int, default=_DEFAULT_CHANGED_VALUES
    )
    parser.add_argument("--import-megabytes", type=_parse_positive_float, default=None)


@dataclass(frozen=True)
class Measured:
    by_target: dict[str, dict[str, Any]]
    digests: list[dict[str, Any]]


def run_measurements(arguments: argparse.Namespace) -> Measured:
    by_target: dict[str, dict[str, Any]] = {}
    digests: list[dict[str, Any]] = []
    for target in arguments.targets:
        found = _measure_in_child(arguments, target)
        label = _build_target_text(found)
        by_target[label] = found
        digests.append(
            {
                "label": label,
                "warehouse": WarehouseKind.GIT.value,
                "values_held": found["values_held"],
                "series_digest": found["series_digest"],
            }
        )
        if not arguments.git_only:
            digests.append({"label": label, **_digest_in_child(arguments, target)})
    return Measured(by_target, digests)


def build_report(measured: Measured) -> str:
    by_target = measured.by_target
    return "\n\n".join(
        [
            _build_partition_table(
                by_target, "partitions_after_import", "The partitions the import wrote"
            ),
            _build_partition_table(
                by_target, "partitions_after_saves", "The partitions after every save"
            ),
            _build_save_table(by_target),
            _build_read_table(
                by_target,
                "reads_after_import",
                _READ_NAMES_AFTER_IMPORT,
                "The reads on the layout the import left",
            ),
            _build_read_table(by_target, "reads", _READ_NAMES, "The reads after every save"),
            _build_store_table(by_target),
            _build_answer_table(by_target),
            _build_digest_table(measured.digests),
        ]
    )


def _parse_targets(given: str) -> tuple[float, ...]:
    return _validate_labels_differ(
        _validate_is_not_empty(
            tuple(_parse_positive_float(target) for target in given.split(",") if target), given
        )
    )


def _parse_counts(given: str) -> tuple[int, ...]:
    return _validate_is_not_empty(
        tuple(_parse_positive_int(count) for count in given.split(",") if count), given
    )


def _validate_is_not_empty(found: tuple[_Number, ...], given: str) -> tuple[_Number, ...]:
    if not found:
        raise argparse.ArgumentTypeError(f"{given!r} names no value")
    return found


def _validate_labels_differ(found: tuple[float, ...]) -> tuple[float, ...]:
    """The report holds one row for each label, so two targets of one label would lose one."""
    labels = {_build_megabytes_text(target) for target in found}
    if len(labels) != len(found):
        raise argparse.ArgumentTypeError(f"two of {found} are written the same way")
    return found


def _parse_positive_int(given: str) -> int:
    """A sheet of no generators writes nothing, and no read repeat medians an empty list."""
    found = int(given)
    if found < 1:
        raise argparse.ArgumentTypeError(f"{given} must be 1 or more")
    return found


def _parse_positive_float(given: str) -> float:
    """A target under one byte would divide by zero where the group count is worked out."""
    found = float(given)
    if not math.isfinite(found * _MEGABYTE) or int(found * _MEGABYTE) < 1:
        raise argparse.ArgumentTypeError(f"{given} must be a finite size of one byte or more")
    return found


def _build_megabytes_text(count: float) -> str:
    return f"{count:g} MB"


def _build_target_text(found: dict[str, Any]) -> str:
    target = _build_megabytes_text(found["target_megabytes"])
    imported = found["import_megabytes"]
    if imported == found["target_megabytes"]:
        return target
    return f"{_build_megabytes_text(imported)} to {target}"


def _measure_in_child(arguments: argparse.Namespace, target: float) -> dict[str, Any]:
    return _run_child(
        target,
        ["run", str(arguments.file), *_build_sheet_arguments(arguments, target)]
        + ["--read-repeats", str(arguments.read_repeats)],
    )


def _digest_in_child(arguments: argparse.Namespace, target: float) -> dict[str, Any]:
    """The non-versioned backend keeps the partition files git holds as blobs, so its digest
    is the cross-backend check."""
    return _run_child(
        target,
        ["digest", str(arguments.file), *_build_sheet_arguments(arguments, target)]
        + ["--warehouse", "non_versioned"],
    )


def _build_sheet_arguments(arguments: argparse.Namespace, target: float) -> list[str]:
    given = [
        "--target-megabytes",
        str(target),
        "--generators",
        ",".join(str(count) for count in arguments.generators),
        "--changed-values",
        str(arguments.changed_values),
    ]
    if arguments.import_megabytes is not None:
        given += ["--import-megabytes", str(arguments.import_megabytes)]
    return given


def _run_child(target: float, given: Sequence[str]) -> dict[str, Any]:
    command = [sys.executable, str(Path(__file__).resolve()), *given]
    finished = subprocess.run(command, capture_output=True, text=True, check=False)
    if finished.returncode != 0:
        raise RuntimeError(
            f"{_build_megabytes_text(target)} {given[0]} failed: "
            f"{finished.stdout}\n{finished.stderr}"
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
                f"| {_build_bytes_text(partition['bytes'])} | {_build_bytes_text(int(mean))} |"
            )
    return f"## {title}\n\n" + "\n".join(rows)


def _build_save_table(measured: dict[str, dict[str, Any]]) -> str:
    rows = [
        "| Target | Generators | Values asked to change | Series written | Time "
        "| Groups written | Partition files written | Parquet bytes added or changed "
        "| Store growth |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        for save in found["saves"]:
            rows.append(
                f"| {label} | {save['generators']} | {save['values_asked_to_change']} "
                f"| {save['series_written']} "
                f"| {save['seconds']:.2f} s | {save['parquet_groups_rewritten']} "
                f"| {save['parquet_files_rewritten']} "
                f"| {_build_bytes_text(save['parquet_bytes_rewritten'])} "
                f"| {_build_bytes_text(save['store_growth_bytes'])} |"
            )
    return "## Each save\n\n" + "\n".join(rows)


def _build_read_table(
    measured: dict[str, dict[str, Any]], key: str, wanted: Sequence[str], title: str
) -> str:
    header = "| Read | " + " | ".join(measured) + " |"
    rows = [header, "| --- " * (len(measured) + 1) + "|"]
    for name in wanted:
        cells = " | ".join(_build_read_text(found[key].get(name)) for found in measured.values())
        rows.append(f"| {name} | {cells} |")
    return f"## {title}\n\n" + "\n".join(rows)


def _build_digest_table(digests: Sequence[dict[str, Any]]) -> str:
    rows = [
        "| Target | Warehouse | Values held | Digest of every value |",
        "| --- | --- | --- | --- |",
    ]
    for found in digests:
        rows.append(
            f"| {found['label']} | {found['warehouse']} | {found['values_held']} "
            f"| `{found['series_digest'][:16]}` |"
        )
    rows.append("")
    rows.append(_build_agreement_text(digests))
    return "## What a read of every value digests to\n\n" + "\n".join(rows)


def _build_agreement_text(digests: Sequence[dict[str, Any]]) -> str:
    found = {digest["series_digest"] for digest in digests}
    if len(found) == 1:
        return f"All {len(digests)} digests agree, so every row answers the same values."
    return f"**The digests do not agree: {len(found)} of them over {len(digests)} rows.**"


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
            f"| {_build_bytes_text(found['store_after_import_bytes'])} "
            f"| {_build_bytes_text(found['store_after_saves_bytes'])} "
            f"| {_build_bytes_text(grown)} |"
        )
    return "## The import and the git store\n\n" + "\n".join(rows)


def _build_answer_table(measured: dict[str, dict[str, Any]]) -> str:
    rows = [
        "| Target | The chart's number | Values held | Series held | The grouped chart's carrier |",
        "| --- | --- | --- | --- | --- |",
    ]
    for label, found in measured.items():
        rows.append(
            f"| {label} | {found['chart_number']} | {found['values_held']} "
            f"| {found['generators_holding_the_series']} "
            f"| {_build_carrier_text(found.get('grouped_chart'))} |"
        )
    return "## What each target answers\n\n" + "\n".join(rows)


def _build_carrier_text(chart: dict[str, Any] | None) -> str:
    if chart is None:
        return "none fits the cell limit"
    return f"`{chart['carrier']}`, {chart['generator_count']} generators"


def _build_read_text(read: dict[str, Any] | None) -> str:
    if read is None:
        return "not measured"
    if read["error"] is not None:
        return str(read["error"])
    return f"{read['seconds']:.2f} s"


def _build_bytes_text(count: int) -> str:
    return f"{count / _MEGABYTE:.1f} MB"


def _measure(arguments: argparse.Namespace) -> dict[str, Any]:
    imported_at = _parse_import_megabytes(arguments)
    counts = arguments.generators
    with _open_project(WarehouseKind.GIT) as (project, warehouse, root):
        imported = _measure_import(warehouse, root, arguments.file, imported_at)
        _set_target(arguments.target_megabytes)
        names = _list_names(project, _GENERATORS)
        plan = ReadPlan(names, arguments.read_repeats, _find_grouped_chart(project))
        after_import = _measure_reads(project, plan, _READ_NAMES_AFTER_IMPORT)
        saves = _measure_saves(project, root, names, counts, arguments.changed_values)
        # The answers run before the reads so that both passes time a warm read.
        answers = _read_answers(project, names)
        return {
            "target_megabytes": arguments.target_megabytes,
            "import_megabytes": imported_at,
            **imported,
            "grouped_chart": None if plan.grouped_chart is None else vars(plan.grouped_chart),
            "reads_after_import": after_import,
            "saves": [vars(save) for save in saves],
            "partitions_after_saves": [vars(found) for found in _list_partitions(root)],
            "store_after_saves_bytes": _read_store_bytes(root),
            **answers,
            "reads": _measure_reads(project, plan, _READ_NAMES),
        }


def _measure_digest(arguments: argparse.Namespace) -> dict[str, Any]:
    kind = WarehouseKind[arguments.warehouse.upper()]
    counts = arguments.generators
    imported_at = _parse_import_megabytes(arguments)
    with _open_project(kind) as (project, warehouse, _):
        _set_target(imported_at)
        _import_network(warehouse, arguments.file)
        _set_target(arguments.target_megabytes)
        names = _list_names(project, _GENERATORS)
        _write_sheets(project, names, counts, arguments.changed_values)
        return {
            "target_megabytes": arguments.target_megabytes,
            "import_megabytes": imported_at,
            "warehouse": kind.value,
            "values_held": _read_value_count(project, _GENERATORS),
            "series_digest": _hash_series_values(project, _GENERATORS),
        }


def _measure_import(
    warehouse: Warehouse, root: Path, file: Path, megabytes: float
) -> dict[str, Any]:
    _set_target(megabytes)
    seconds = _measure_seconds(lambda: _import_network(warehouse, file))
    return {
        "import_seconds": seconds,
        "store_after_import_bytes": _read_store_bytes(root),
        "partitions_after_import": [vars(found) for found in _list_partitions(root)],
    }


def _read_answers(project: Project, names: Sequence[str]) -> dict[str, Any]:
    return {
        "generators_holding_the_series": len(names),
        "chart_number": _read_chart_number_or_reason(project, _GENERATORS),
        "values_held": _read_value_count(project, _GENERATORS),
        "series_digest": _hash_series_values(project, _GENERATORS),
    }


def _read_chart_number_or_reason(project: Project, selection: SeriesSelection) -> float | str:
    try:
        return _read_chart_number(project, selection)
    except Exception as refusal:
        return _build_refusal_text(refusal)


def _set_target(megabytes: float) -> None:
    """A partition is split at the first write, so the target is set before each one."""
    _series_files.TARGET_FILE_BYTES = int(megabytes * _MEGABYTE)


def _parse_import_megabytes(arguments: argparse.Namespace) -> float:
    given = arguments.import_megabytes
    return float(arguments.target_megabytes if given is None else given)


def _read_chart_number(project: Project, selection: SeriesSelection) -> float:
    answered = project.read_grouped_values(_NETWORK, _build_chart_query(selection))
    found = answered.series[0].values[0]
    if found is None:
        raise RuntimeError(f"{selection.chart_formula} answered no number")
    return float(found)


def _read_value_count(project: Project, selection: SeriesSelection) -> int:
    index = _read_index(project, selection)
    return sum(series.length for series in index.series)


def _read_index(project: Project, selection: SeriesSelection) -> SeriesIndex:
    return project.get_series_index(
        _NETWORK, url_tokens=(selection.url_token,), attributes=(selection.attribute,)
    )


@contextmanager
def _open_project(kind: WarehouseKind) -> Iterator[tuple[Project, Warehouse, Path]]:
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        storage = StorageConfig(warehouse_kind=kind, root_path=str(root))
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


def _list_names(project: Project, selection: SeriesSelection) -> list[str]:
    index = _read_index(project, selection)
    return sorted(series.identity.component_name for series in index.series)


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


def _write_sheets(
    project: Project, names: Sequence[str], counts: Sequence[int], changed_values: int
) -> None:
    for position, count in enumerate(counts):
        _write_sheet(project, _build_body(project, names[:count], changed_values, position))


def _build_body(
    project: Project, names: Sequence[str], changed_values: int, position: int
) -> bytes:
    held = _read_values(project, _GENERATORS, names)
    for values in held.values():
        for index in range(min(changed_values, len(values))):
            values[index] = 0.1 + 0.01 * position + 0.001 * index
    return json.dumps({_GENERATORS.url_token: {_GENERATORS.attribute: held}}).encode("utf-8")


def _read_values(
    project: Project, selection: SeriesSelection, names: Sequence[str]
) -> dict[str, list[float]]:
    read = project.read_series(
        _NETWORK,
        url_tokens=(selection.url_token,),
        attributes=(selection.attribute,),
        component_names=names,
    )
    body = json.loads(b"".join(read.iterate_json()))
    series = body["series"][selection.url_token][selection.attribute]
    return {name: list(series[name]) for name in names}


def _hash_series_values(project: Project, selection: SeriesSelection) -> str:
    """The order is the component names, so two layouts of the same values digest the same."""
    digest = hashlib.sha256()
    names = _list_names(project, selection)
    for start in range(0, len(names), _DIGEST_BATCH):
        batch = names[start : start + _DIGEST_BATCH]
        held = _read_values(project, selection, batch)
        for name in batch:
            digest.update(json.dumps([name, held[name]], separators=(",", ":")).encode("utf-8"))
    return digest.hexdigest()


def _measure_one_save(
    project: Project, root: Path, body: bytes, count: int, changed_values: int
) -> Save:
    before_commit = _read_current_commit(root)
    before_bytes = _read_store_bytes(root)
    written: list[int] = []
    seconds = _measure_seconds(lambda: written.append(_write_sheet(project, body)))
    after_commit = _read_current_commit(root)
    rewritten = _list_written_files(root, before_commit, after_commit)
    sizes = _read_blob_sizes(root, after_commit)
    return Save(
        generators=count,
        values_asked_to_change=count * changed_values,
        series_written=written[0],
        seconds=seconds,
        store_growth_bytes=_read_store_bytes(root) - before_bytes,
        parquet_files_rewritten=len(rewritten),
        parquet_groups_rewritten=_calculate_groups_written(rewritten),
        parquet_bytes_rewritten=sum(sizes.get(path, 0) for path in rewritten),
    )


def _calculate_groups_written(paths: Sequence[str]) -> int:
    """A group written as several files counts once, so a file count above this is a split."""
    groups = set()
    for path in paths:
        matched = _PARTITION.search(path)
        if matched is None:
            continue
        found = _series_files.find_group_file(matched.group(2))
        groups.add((matched.group(1), None if found is None else found.group))
    return len(groups)


def _write_sheet(project: Project, body: bytes) -> int:
    summary = project.write_series(_NETWORK, [body], title="sheet")
    return len(summary.changed)


def _measure_reads(
    project: Project, plan: ReadPlan, wanted: Sequence[str]
) -> dict[str, dict[str, Any]]:
    reads = _build_reads(project, plan)
    return {
        name: _measure_seconds_or_report(reads[name], plan.repeats)
        for name in wanted
        if name in reads
    }


def _build_reads(project: Project, plan: ReadPlan) -> dict[str, Callable[[], Any]]:
    oldest = min(project.list_versions(_NETWORK), key=lambda version: version.version_number)
    loads = _list_names(project, _LOADS)
    chart = plan.grouped_chart
    grouped = None if chart is None else _build_grouped_read(project, chart)
    return {
        "one_series": lambda: _read_one_series(project, _GENERATORS, plan.names[0], None),
        "series_index": lambda: project.get_series_index(_NETWORK),
        "chart_query": lambda: _read_chart_number(project, _GENERATORS),
        **({} if grouped is None else {"grouped_chart_query": grouped}),
        "older_version": lambda: _read_one_series(
            project, _GENERATORS, plan.names[0], oldest.version_id
        ),
        "one_load_series": lambda: _read_one_series(project, _LOADS, loads[0], None),
        "load_chart_query": lambda: _read_chart_number(project, _LOADS),
    }


def _build_grouped_read(project: Project, chart: GroupedChart) -> Callable[[], Any]:
    query = _build_carrier_chart_query(chart.carrier)
    return lambda: project.read_grouped_values(_NETWORK, query)


def _find_grouped_chart(project: Project) -> GroupedChart | None:
    """The engine answers a grouped chart on a grid and keeps its cell limit, so a carrier
    above some size is refused, and None means no carrier of this network fits. The search
    runs the chosen query once, on the version the import left, which is one run more than
    any other read gets there."""
    for carrier, count in _list_carriers_by_size(project):
        if _can_answer(project, _build_carrier_chart_query(carrier)):
            return GroupedChart(carrier, count)
    return None


def _list_carriers_by_size(project: Project) -> list[tuple[str, int]]:
    """A count over a filter reads the filter's keys and no series values."""
    answered = project.read_grouped_values(_NETWORK, _build_carrier_count_query())
    counted = zip(answered.keys[0].values, answered.series[0].values, strict=True)
    found = [(int(count or 0), carrier) for carrier, count in counted if carrier is not None]
    return [(carrier, count) for count, carrier in sorted(found, reverse=True)]


def _build_carrier_count_query() -> ValueQuery:
    return ValueQuery(
        group_by=(_CARRIER,),
        aggregate=Aggregate.COUNT,
        filter=ValueFilter(component_type="Generator"),
    )


def _build_carrier_chart_query(carrier: str) -> ValueQuery:
    return ValueQuery(
        expression=_GENERATORS.chart_formula,
        group_by=(_CARRIER,),
        filter=ValueFilter(
            component_type="Generator",
            conditions=(FilterCondition(_CARRIER, FilterOperator.IN, (carrier,)),),
        ),
    )


def _can_answer(project: Project, query: ValueQuery) -> bool:
    try:
        project.read_grouped_values(_NETWORK, query)
    except QueryTooLargeError:
        return False
    return True


def _read_one_series(
    project: Project, selection: SeriesSelection, name: str, version_id: VersionId | None
) -> int:
    read = project.read_series(
        _NETWORK,
        version_id=version_id,
        url_tokens=(selection.url_token,),
        attributes=(selection.attribute,),
        component_names=(name,),
    )
    return sum(len(chunk) for chunk in read.iterate_json())


def _build_chart_query(selection: SeriesSelection) -> ValueQuery:
    """This query names no group, so it compiles to storage and keeps no cell limit, whatever
    the files hold."""
    return ValueQuery(expression=f"sum({selection.chart_formula})")


def _measure_seconds(work: Callable[[], Any]) -> float:
    started = time.perf_counter()
    work()
    return time.perf_counter() - started


def _measure_seconds_or_report(work: Callable[[], Any], repeats: int) -> dict[str, Any]:
    times: list[float] = []
    for _ in range(repeats):
        started = time.perf_counter()
        try:
            work()
        except Exception as refusal:
            return {
                "seconds": time.perf_counter() - started,
                "error": _build_refusal_text(refusal),
                "runs": times,
            }
        times.append(time.perf_counter() - started)
    return {"seconds": statistics.median(times), "error": None, "runs": times}


def _build_refusal_text(refusal: Exception) -> str:
    return f"{type(refusal).__name__}: {refusal}"


def _list_partitions(root: Path) -> list[Partition]:
    held: dict[str, _PartitionTally] = {}
    for path, size in _read_blob_sizes(root, _read_current_commit(root)).items():
        matched = _PARTITION.search(path)
        if matched is not None:
            held.setdefault(matched.group(1), _PartitionTally()).add_file(size, matched.group(2))
    partitions = [found.build_partition(name) for name, found in held.items()]
    return sorted(partitions, key=lambda partition: partition.bytes, reverse=True)


@dataclass
class _PartitionTally:
    files: int = 0
    bytes: int = 0
    groups: set[int] = field(default_factory=set)

    def add_file(self, size: int, file_name: str) -> None:
        self.files += 1
        self.bytes += size
        found = _series_files.find_group_file(file_name)
        if found is not None:
            self.groups.add(found.group)

    def build_partition(self, name: str) -> Partition:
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
    """The partition files the save added or changed. A deleted file is not a written one: a
    save can store a group as fewer files than the import did."""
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
        _git._build_git_command(["-C", str(root), *arguments]),
        capture_output=True,
        text=True,
        check=True,
    )
    return finished.stdout


def _read_store_bytes(root: Path) -> int:
    return sum(path.stat().st_size for path in (root / ".git").rglob("*") if path.is_file())


if __name__ == "__main__":
    main()
