from __future__ import annotations

import json
import platform
import shutil
import subprocess
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from importlib import metadata
from pathlib import Path
from typing import Any

from .files import (
    COVERAGE_FILE,
    KILLS_FILE,
    MUTANTS_FILE,
    PROGRESS_FILE,
    RUN_FILE,
    RUNS_FILE,
    SUMMARY_FILE,
    TESTS_FILE,
)
from .levels import classify_test
from .records import (
    KillRow,
    MutantRecord,
    RunRecord,
    SuiteRecord,
    iterate_jsonl,
    read_kill_rows,
    read_mutant_records,
    read_run_records,
    write_jsonl,
)
from .settings import Settings

EQUIVALENT = "equivalent"
_SHOWN_STATUSES = ("killed", "survived", "timeout", "suspicious", "no_tests", "not_run")


@dataclass(frozen=True)
class Inputs:
    coverage: Path
    packages: Path


def build_report(settings: Settings, inputs: Inputs, output: Path) -> None:
    mutants = _mark_equivalents(
        _read_mutants(settings, inputs.packages), _read_equivalents(settings)
    )
    output.mkdir(parents=True, exist_ok=True)
    write_jsonl(output / MUTANTS_FILE, mutants)
    write_jsonl(output / KILLS_FILE, _read_kills(settings, inputs.packages))
    write_jsonl(
        output / TESTS_FILE, _build_suite(settings, read_run_records(inputs.coverage / RUNS_FILE))
    )
    shutil.copyfile(inputs.coverage / COVERAGE_FILE, output / COVERAGE_FILE)
    run = _build_run(settings, mutants, inputs.packages)
    (output / RUN_FILE).write_text(
        json.dumps(run, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    (output / SUMMARY_FILE).write_text(_build_summary(run), encoding="utf-8")


def _read_mutants(settings: Settings, packages: Path) -> list[MutantRecord]:
    return [
        mutant
        for package in settings.packages
        for mutant in read_mutant_records(packages / package.name / MUTANTS_FILE)
    ]


def _read_kills(settings: Settings, packages: Path) -> list[KillRow]:
    return [
        row
        for package in settings.packages
        for row in read_kill_rows(packages / package.name / KILLS_FILE)
    ]


def _read_equivalents(settings: Settings) -> set[str]:
    """The register is a person's or an agent's judgement that no test can kill a mutant,
    one ``{"mutant": ..., "reason": ...}`` to a line."""
    return {row["mutant"] for row in iterate_jsonl(settings.equivalents)}


def _mark_equivalents(mutants: Sequence[MutantRecord], equivalents: set[str]) -> list[MutantRecord]:
    return [
        replace(mutant, status=EQUIVALENT)
        if mutant.mutant in equivalents and mutant.status == "survived"
        else mutant
        for mutant in mutants
    ]


def _build_suite(settings: Settings, runs: Sequence[RunRecord]) -> list[SuiteRecord]:
    return [
        SuiteRecord(
            test=run.test,
            file=run.file,
            level=classify_test(run, settings.levels),
            feature=run.feature,
            markers=run.markers,
            duration_s=run.duration_s,
            result_without_mutant=run.result,
        )
        for run in runs
    ]


def _build_run(
    settings: Settings, mutants: Sequence[MutantRecord], packages: Path
) -> dict[str, Any]:
    return {
        "commit": _read_commit(settings.root),
        "mutmut": _read_mutmut_version(settings, packages),
        "python": platform.python_version(),
        "levels": [level.name for level in settings.levels],
        "packages": {
            package.name: _describe_package(packages / package.name, mutants, package.name)
            for package in settings.packages
        },
    }


def _describe_package(folder: Path, mutants: Sequence[MutantRecord], name: str) -> dict[str, Any]:
    """``is_complete`` says every mutant the matrix plans has rows; a test may be judged
    redundant only on packages that are complete."""
    progress_path = folder / PROGRESS_FILE
    if not progress_path.exists():
        return {"is_reported": False}
    progress = json.loads(progress_path.read_text(encoding="utf-8"))
    statuses = Counter(mutant.status for mutant in mutants if mutant.package == name)
    return {
        "is_reported": True,
        "statuses": dict(sorted(statuses.items())),
        "matrix": progress,
        "is_complete": progress["with_rows"] == progress["planned"] and not statuses["not_run"],
    }


def _read_commit(root: Path) -> str:
    completed = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True
    )
    return completed.stdout.strip()


def _read_mutmut_version(settings: Settings, packages: Path) -> str | None:
    """From the packages' own records: the report job runs without the project installed."""
    for package in settings.packages:
        progress = packages / package.name / PROGRESS_FILE
        if progress.exists():
            return str(json.loads(progress.read_text(encoding="utf-8"))["mutmut"])
    return _read_version("mutmut")


def _read_version(distribution: str) -> str | None:
    try:
        return metadata.version(distribution)
    except metadata.PackageNotFoundError:
        return None


def _build_summary(run: Mapping[str, Any]) -> str:
    header = ["package", *_SHOWN_STATUSES, "matrix rows", "complete"]
    lines = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    lines += [_build_summary_row(name, package) for name, package in run["packages"].items()]
    return f"## Mutation tests at {run['commit'][:12]}\n\n" + "\n".join(lines) + "\n"


def _build_summary_row(name: str, package: Mapping[str, Any]) -> str:
    if not package["is_reported"]:
        return f"| {name} | " + " | ".join(["-"] * len(_SHOWN_STATUSES)) + " | not reported | no |"
    counts = [str(package["statuses"].get(status, 0)) for status in _SHOWN_STATUSES]
    matrix = f"{package['matrix']['with_rows']} of {package['matrix']['planned']}"
    return (
        f"| {name} | "
        + " | ".join(counts)
        + f" | {matrix} | {'yes' if package['is_complete'] else 'no'} |"
    )
