from __future__ import annotations

import json
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class RunRecord:
    """One test's result in one pytest session, as the kit's pytest plugin saw it."""

    test: str
    file: str
    markers: tuple[str, ...]
    feature: str | None
    result: str
    duration_s: float
    message: str | None


@dataclass(frozen=True)
class MutantRecord:
    mutant: str
    package: str
    file: str
    function: str
    lines: tuple[int, ...]
    diff: str
    status: str
    is_executed: bool


@dataclass(frozen=True)
class KillRow:
    mutant: str
    test: str
    result: str


@dataclass(frozen=True)
class SuiteRecord:
    test: str
    file: str
    level: str
    feature: str | None
    markers: tuple[str, ...]
    duration_s: float
    result_without_mutant: str


def write_jsonl(path: Path, rows: Iterable[Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as sink:
        for row in rows:
            sink.write(json.dumps(asdict(row), sort_keys=True) + "\n")


def iterate_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    if not path.exists():
        return
    with path.open(encoding="utf-8") as source:
        for line in source:
            if line.strip():
                yield json.loads(line)


def read_run_records(path: Path) -> list[RunRecord]:
    phases: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in iterate_jsonl(path):
        phases[row["test"]].append(row)
    return [_build_run_record(rows) for rows in phases.values()]


def _build_run_record(phases: Sequence[Mapping[str, Any]]) -> RunRecord:
    first = phases[0]
    return RunRecord(
        test=first["test"],
        file=first.get("file", first["test"].partition("::")[0]),
        markers=tuple(first.get("markers", ())),
        feature=first.get("feature"),
        result=_decide_result({phase["when"]: phase["outcome"] for phase in phases}),
        duration_s=sum(phase["duration_s"] for phase in phases),
        message=next((phase["message"] for phase in phases if phase["message"]), None),
    )


def _decide_result(outcome_by_phase: Mapping[str, str]) -> str:
    if outcome_by_phase.get("call") == "failed":
        return "failed"
    if "failed" in outcome_by_phase.values():
        return "error"
    if "skipped" in outcome_by_phase.values():
        return "skipped"
    return "passed" if outcome_by_phase.get("call") == "passed" else "error"


def read_mutant_records(path: Path) -> list[MutantRecord]:
    return [MutantRecord(**(row | {"lines": tuple(row["lines"])})) for row in iterate_jsonl(path)]


def read_kill_rows(path: Path) -> list[KillRow]:
    return [KillRow(**row) for row in iterate_jsonl(path)]
