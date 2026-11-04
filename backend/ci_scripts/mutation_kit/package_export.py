from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from importlib import metadata
from pathlib import Path

from .coverage_map import CoverageMap
from .files import KILLS_FILE, MUTANTS_FILE, PROGRESS_FILE
from .matrix import MatrixRun, fill_kill_matrix, plan_mutant
from .mutant_source import MutantSource, describe_mutant
from .mutmut_runner import MutantResult, list_mutant_results
from .records import MutantRecord, RunRecord, write_jsonl
from .settings import Package, Settings


@dataclass(frozen=True)
class Evidence:
    coverage: CoverageMap
    runs: Mapping[str, RunRecord]


def export_package(run: MatrixRun, evidence: Evidence, output: Path) -> None:
    package, settings = run.package, run.settings
    described = [(result, _describe(result)) for result in list_mutant_results(package)]
    planned = [
        plan
        for result, source in described
        if (plan := plan_mutant(result, source, evidence.coverage, evidence.runs, settings))
        is not None
    ]
    rows_by_mutant = fill_kill_matrix(planned, run)
    rows = [row for mutant_rows in rows_by_mutant.values() for row in mutant_rows]
    records = [
        _build_record(package, settings, evidence.coverage, result, source)
        for result, source in described
    ]
    write_jsonl(output / MUTANTS_FILE, records)
    write_jsonl(output / KILLS_FILE, rows)
    progress = {
        "planned": len(planned),
        "with_rows": len(rows_by_mutant),
        "mutmut": metadata.version("mutmut"),
    }
    (output / PROGRESS_FILE).write_text(json.dumps(progress), encoding="utf-8")


def _describe(result: MutantResult) -> MutantSource:
    """A function mutmut copied but the original no longer holds, as after a rename it has
    not regenerated, keeps its name and no lines."""
    try:
        return describe_mutant(result.mutant, result.original, result.mutated, result.spans)
    except (KeyError, StopIteration, ValueError):
        function = result.mutant.rpartition(".")[2].rpartition("__mutmut_")[0]
        return MutantSource(function=function, lines=(), statement_lines=(), diff="")


def _build_record(
    package: Package,
    settings: Settings,
    coverage: CoverageMap,
    result: MutantResult,
    source: MutantSource,
) -> MutantRecord:
    return MutantRecord(
        mutant=result.mutant,
        package=package.name,
        file=result.original.resolve().relative_to(settings.root).as_posix(),
        function=source.function,
        lines=source.lines,
        diff=source.diff,
        status=result.status,
        is_executed=coverage.is_executed(result.original.resolve(), source.statement_lines),
    )
