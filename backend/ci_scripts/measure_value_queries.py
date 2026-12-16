"""Time every formula query of the shared catalogue against one stored network.

Usage: ``uv run python ci_scripts/measure_value_queries.py --root PATH [--project NAME]
[--network NAME] [--json PATH] [--repeats R] [--only CASE_ID ...]``

``--root`` is a storage root ``build_elec_scale_fixture.py`` wrote. The script reads each
case twice: the first read pays for whatever that case's own plan must extract, and the
repeat read pays for what a warm cache does not. Both are reported, because a regression in
either one is a regression a user feels. ``--repeats`` raises the number of repeat reads,
and their median becomes the repeat time.

**One process reads every case, so the first case pays the parse of the stored document and
the cases after it do not.** The warehouse keeps the parsed document of a commit, and every
case reads one commit. Giving each case a warehouse of its own would make every first read
pay one parse of the same document, which says nothing about the formula and costs the run
one parse for each case. The order of the cases is the catalogue's own and does not change,
so one night's first read compares with another night's.

The cases are ``tz_ps_testing.expression_catalogue.list_cases``, which is the same
catalogue the correctness suite of #3135 answers, plus the hourly availability charts
#3136 names over a day, a week and the whole year.

A refusal is a result, not a failure. A read whose answer holds more numbers than one
query may answer gives ``QueryTooLargeError``, and the table records the refusal and its
type: a reading that starts to refuse, or stops refusing, is a change in what a user can
ask for.

**This script installs an OpenTelemetry tracer provider**, so the three spans
``tz_ps_datawarehouse.phases`` names can be read. A provider cannot be replaced once it is
installed, so no test process may import this module; the test of it runs the script in a
child process.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import statistics
import subprocess
import time
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

import duckdb
from tz_ps_datawarehouse import (
    ANSWER_SQL_SPAN,
    BYTE_COUNT_ATTRIBUTE,
    ENTRY_COUNT_ATTRIBUTE,
    GIT_EXTRACTION_SPAN,
    SERIES_VALIDATION_SPAN,
)
from tz_ps_testing.expression_catalogue import ExpressionCase, list_cases
from value_query_readings import ANSWERED

if TYPE_CHECKING:
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
    from tz_ps_models import ValueQuery

    from tz_ps_conductor.project import Project

PROJECT = "Demo"

NETWORK = "elec"

GIT_MEMORY_LIMIT_BYTES = 1024**3
"""The limit the git baseline reads under, which the benchmark records beside each
timing: a timing read under another limit is not comparable with it."""

_PHASE_SPANS = (GIT_EXTRACTION_SPAN, SERIES_VALIDATION_SPAN, ANSWER_SQL_SPAN)

_SPAN_ATTRIBUTES = (ENTRY_COUNT_ATTRIBUTE, BYTE_COUNT_ATTRIBUTE)


@dataclass(frozen=True)
class Phase:
    span: str
    seconds: float
    attributes: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class Reading:
    seconds: float
    outcome: str
    rows: int | None
    phases: list[Phase]

    @property
    def is_answered(self) -> bool:
        return self.outcome == ANSWERED


@dataclass(frozen=True)
class CaseTiming:
    case_id: str
    expression: str
    workload: str
    """The request's shape, from ``Request.build_workload_key``. The comparison reads it to
    tell a case that was edited from a case that got slower."""
    first: Reading
    repeats: list[Reading]

    @property
    def repeat_seconds(self) -> float | None:
        answered = [held.seconds for held in self.repeats if held.is_answered]
        return statistics.median(answered) if answered else None


@dataclass(frozen=True)
class Run:
    revision: str
    runner: dict[str, Any]
    settings: dict[str, Any]
    shape: dict[str, Any]
    storage: dict[str, Any]
    timings: list[CaseTiming]


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parse_arguments(argv)
    root = Path(arguments.root).resolve()
    _configure_storage(root, arguments.memory_limit_bytes)
    exporter = _install_tracing()
    run = Run(
        revision=_read_revision(),
        runner=_read_runner(),
        settings=_read_settings(arguments),
        shape=_read_network_shape(arguments),
        storage=_read_storage_facts(root),
        timings=_measure_cases(arguments, exporter),
    )
    print(_build_table(run))
    if arguments.json:
        Path(arguments.json).write_text(json.dumps(_build_document(run), indent=2))
        print(f"\nwrote {Path(arguments.json).resolve()}")
    return 0


def _parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, help="a storage root the builder wrote")
    parser.add_argument("--project", default=PROJECT)
    parser.add_argument("--network", default=NETWORK)
    parser.add_argument("--json", default=None, help="where to write the whole run")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--memory-limit-bytes", type=int, default=GIT_MEMORY_LIMIT_BYTES)
    parser.add_argument("--only", nargs="+", default=None, help="run these case ids alone")
    arguments = parser.parse_args(argv)
    _validate_case_ids(parser, arguments.only)
    return arguments


def _validate_case_ids(parser: argparse.ArgumentParser, only: Sequence[str] | None) -> None:
    """A misspelt id would otherwise measure nothing and exit 0, and the run would look
    like a benchmark that answered no case."""
    if only is None:
        return
    known = {case.case_id for case in list_cases()}
    unknown = sorted(set(only) - known)
    if unknown:
        parser.error(f"no case carries the id {', '.join(unknown)}")


def _configure_storage(root: Path, memory_limit_bytes: int) -> None:
    os.environ["TZ_PS_CONDUCTOR_CONFIG"] = json.dumps(
        {
            "storage": {
                "root_path": str(root),
                "warehouse_kind": "GIT",
                "duckdb_memory_limit_bytes": memory_limit_bytes,
            }
        }
    )


def _install_tracing() -> InMemorySpanExporter:
    """A provider cannot be replaced once a tracer resolves it, so this runs before the
    first warehouse read and never in a test process."""
    from opentelemetry import trace
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SimpleSpanProcessor
    from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    trace.set_tracer_provider(provider)
    return exporter


def _measure_cases(
    arguments: argparse.Namespace, exporter: InMemorySpanExporter
) -> list[CaseTiming]:
    from tz_ps_conductor.project import Project

    # The project is read once, outside every timed region: building the warehouse is not
    # part of a query, and it would otherwise land on the first case's first read.
    project = Project.get(arguments.project)
    timings = []
    for case in _iterate_requests(arguments.only):
        query = case.request.build_query(case.expression)
        readings = [
            _read_once(project, arguments, query, exporter)
            for _ in range(1 + max(arguments.repeats, 0))
        ]
        timings.append(
            CaseTiming(
                case.case_id,
                case.expression,
                case.request.build_workload_key(),
                readings[0],
                readings[1:],
            )
        )
        print(f"  {case.case_id}: {readings[0].outcome} in {readings[0].seconds:.3f}s")
    return timings


def _iterate_requests(only: Sequence[str] | None) -> Iterator[ExpressionCase]:
    kept = None if only is None else frozenset(only)
    for case in list_cases():
        if kept is None or case.case_id in kept:
            yield case


def _read_once(
    project: Project,
    arguments: argparse.Namespace,
    query: ValueQuery,
    exporter: InMemorySpanExporter,
) -> Reading:
    from tz_ps_models.errors import ModelsError

    from tz_ps_conductor.errors import ConductorError

    exporter.clear()
    started = time.perf_counter()
    try:
        answered = project.read_grouped_values(arguments.network, query)
        outcome, rows = ANSWERED, _count_rows(answered)
    except (ConductorError, ModelsError) as refusal:
        # Only a typed refusal is a result; any other error is a fault and fails the step.
        outcome, rows = type(refusal).__name__, None
    seconds = time.perf_counter() - started
    return Reading(seconds, outcome, rows, _list_phases(exporter))


def _count_rows(answered: Any) -> int:
    return sum(len(held.values) for held in answered.series)


def _list_phases(exporter: InMemorySpanExporter) -> list[Phase]:
    phases = []
    for span in exporter.get_finished_spans():
        if span.name not in _PHASE_SPANS or span.end_time is None or span.start_time is None:
            continue
        phases.append(
            Phase(
                span.name,
                (span.end_time - span.start_time) / 1e9,
                _read_span_counts(span.attributes or {}),
            )
        )
    return phases


def _read_span_counts(attributes: Mapping[str, object]) -> dict[str, int]:
    counts = {}
    for name in _SPAN_ATTRIBUTES:
        held = attributes.get(name)
        if isinstance(held, int):
            counts[name] = held
    return counts


def _read_revision() -> str:
    try:
        found = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True
        )
    except (OSError, subprocess.CalledProcessError):
        return os.environ.get("GITHUB_SHA", "unknown")
    return found.stdout.strip()


def _read_runner() -> dict[str, Any]:
    return {
        "name": os.environ.get("RUNNER_NAME", platform.node()),
        "class": os.environ.get("RUNNER_ENVIRONMENT", "local"),
        "os": platform.platform(),
        "machine": platform.machine(),
        "cpus": os.cpu_count(),
        "memory_bytes": _read_memory_bytes(),
    }


def _read_memory_bytes() -> int | None:
    try:
        return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (OSError, ValueError, AttributeError):
        return None


def _read_settings(arguments: argparse.Namespace) -> dict[str, Any]:
    return {
        "backend": "GIT",
        "duckdb_version": duckdb.__version__,
        "duckdb_memory_limit_bytes": arguments.memory_limit_bytes,
        "duckdb_threads": _read_duckdb_threads(),
        "repeats": arguments.repeats,
    }


def _read_duckdb_threads() -> int | None:
    """What DuckDB decides for itself. The warehouse has no thread setting, so a timing
    taken on a machine of another core count is not comparable."""
    with duckdb.connect() as connection:
        found = connection.execute("SELECT current_setting('threads')").fetchone()
    return None if found is None else int(found[0])


def _read_network_shape(arguments: argparse.Namespace) -> dict[str, Any]:
    """What the run read over, which the comparison reads as the subject: a timing taken
    over more components, a longer time axis or other numbers answers another question."""
    from tz_ps_conductor.project import Project

    record = Project.get(arguments.project).get_network_record(arguments.network)
    return {
        "snapshots": len(record.timesteps),
        "components": dict(sorted(record.component_counts.items())),
        "fixture": _read_fixture_digest(),
    }


_FIXTURE_SOURCES = ("build_elec_scale_fixture.py", "synthetic_inputs.py")


def _read_fixture_digest() -> str:
    """The two scripts that decide every number in the root, so a change that keeps the
    counts still ends the comparison: another seed, or another carrier storing a series.

    The files beside this script are the ones that wrote the root it reads, because
    ``build_benchmark_root.sh`` keys its cached root on them and builds again when either
    changes. Their digest alone, never that key, which covers ``src`` and ``libs/*/src``
    too: the release leg restores today's scripts over a tag's own source, so a key holding
    the source would make every release reference incomparable.
    """
    digest = hashlib.sha256()
    for name in _FIXTURE_SOURCES:
        digest.update((Path(__file__).parent / name).read_bytes())
    return digest.hexdigest()[:16]


def _read_storage_facts(root: Path) -> dict[str, Any]:
    """What the read has to get through: how many parquet files the root holds, how many
    row groups they hold between them, and how many bytes they take."""
    files = sorted(root.rglob("*.parquet"))
    facts: dict[str, Any] = {
        "parquet_files": len(files),
        "parquet_bytes": sum(held.stat().st_size for held in files),
    }
    facts["parquet_row_groups"] = _count_row_groups(files)
    return facts


def _count_row_groups(files: Sequence[Path]) -> int | None:
    if not files:
        return 0
    try:
        with duckdb.connect() as connection:
            found = connection.execute(
                "SELECT sum(num_row_groups) FROM parquet_file_metadata(?)",
                [[str(held) for held in files]],
            ).fetchone()
    except duckdb.Error:
        return None
    return None if found is None or found[0] is None else int(found[0])


def _build_table(run: Run) -> str:
    header = (
        "| case | first read | repeat read | outcome | rows | git extract | validate | answer |"
    )
    rule = "| --- | --- | --- | --- | --- | --- | --- | --- |"
    return "\n".join([header, rule, *(_build_row(held) for held in run.timings)])


def _build_row(timing: CaseTiming) -> str:
    repeat = timing.repeat_seconds
    cells = [
        timing.case_id,
        f"{timing.first.seconds:.3f}s",
        "n/a" if repeat is None else f"{repeat:.3f}s",
        timing.first.outcome,
        "n/a" if timing.first.rows is None else f"{timing.first.rows:,}",
        *(_build_phase_cell(timing.first, span) for span in _PHASE_SPANS),
    ]
    return f"| {' | '.join(cells)} |"


def _build_phase_cell(reading: Reading, span: str) -> str:
    held = [phase.seconds for phase in reading.phases if phase.span == span]
    return "-" if not held else f"{sum(held):.3f}s"


def _build_document(run: Run) -> dict[str, Any]:
    return {
        "recorded_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "revision": run.revision,
        "runner": run.runner,
        "settings": run.settings,
        "shape": run.shape,
        "storage": run.storage,
        "cases": [asdict(held) for held in run.timings],
    }


if __name__ == "__main__":
    raise SystemExit(main())
