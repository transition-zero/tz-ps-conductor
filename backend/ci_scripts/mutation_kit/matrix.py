from __future__ import annotations

import hashlib
import json
import subprocess
import threading
import time
from collections.abc import Iterable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory

from .coverage_map import CoverageMap
from .coverage_run import PLUGIN, build_root_arguments
from .mutant_source import MutantSource
from .mutmut_runner import MutantResult
from .processes import Finished, build_environment, run_until
from .pytest_plugin import RECORD_PATH_VARIABLE
from .records import KillRow, RunRecord, iterate_jsonl, read_run_records
from .settings import Package, Settings

CACHE_FILE = Path("mutation_kit") / "kill-matrix.jsonl"
MUTANT_VARIABLE = "MUTANT_UNDER_TEST"
FORCED_FAILURE = "fail"
# pytest's exit codes when the session ran its tests: every test passed, or some failed.
SESSION_RAN = {0, 1}
_NO_MUTANT = ""
_MATRIX_STATUSES = {"killed", "survived"}
_FAILED = {"failed", "error"}


class MatrixSetupError(Exception):
    pass


@dataclass(frozen=True)
class PlannedMutant:
    mutant: str
    tests: tuple[str, ...]
    stamp: str
    timeout_s: float


@dataclass(frozen=True)
class MatrixRun:
    package: Package
    settings: Settings
    deadline: float


def plan_mutant(
    result: MutantResult,
    source: MutantSource,
    coverage: CoverageMap,
    runs: Mapping[str, RunRecord],
    settings: Settings,
) -> PlannedMutant | None:
    """``None`` for a mutant the matrix leaves out: one mutmut could not judge, or one no
    passing test runs."""
    if result.status not in _MATRIX_STATUSES:
        return None
    tests = _list_passing_tests(
        coverage.list_tests_running(result.original.resolve(), source.statement_lines), runs
    )
    if not tests:
        return None
    limits = settings.limits
    seconds = sum(runs[test].duration_s for test in tests)
    return PlannedMutant(
        mutant=result.mutant,
        tests=tests,
        stamp=_build_stamp(result.function_hash, tests, runs, settings.test_root),
        timeout_s=seconds * limits.matrix_timeout_multiplier + limits.matrix_timeout_seconds,
    )


def fill_kill_matrix(planned: Sequence[PlannedMutant], run: MatrixRun) -> dict[str, list[KillRow]]:
    """Runs each mutant whose cached rows are stale, cheapest first, until the deadline,
    and answers the rows of each planned mutant that has current ones, by mutant."""
    cache_path = run.package.mutants / CACHE_FILE
    cached = _load_cache(cache_path)
    stale = sorted(
        (plan for plan in planned if cached.get(plan.mutant, ("", []))[0] != plan.stamp),
        key=lambda plan: plan.timeout_s,
    )
    if stale:
        _validate_mutants_are_imported(stale[0], run)
    cached |= _run_stale(stale, run, cache_path)
    current = {plan.mutant: cached[plan.mutant] for plan in planned if _is_current(plan, cached)}
    _save_cache(cache_path, current)
    return {mutant: rows for mutant, (_, rows) in current.items()}


def _list_passing_tests(tests: Iterable[str], runs: Mapping[str, RunRecord]) -> tuple[str, ...]:
    return tuple(sorted(test for test in tests if test in runs and runs[test].result == "passed"))


def _build_stamp(
    function_hash: str, tests: Sequence[str], runs: Mapping[str, RunRecord], root: Path
) -> str:
    files = sorted({runs[test].file for test in tests})
    parts = [function_hash, *tests, *(_hash_file(root / file) for file in files)]
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()


@cache
def _hash_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else ""


def _is_current(plan: PlannedMutant, cached: Mapping[str, tuple[str, list[KillRow]]]) -> bool:
    return plan.mutant in cached and cached[plan.mutant][0] == plan.stamp


def _run_stale(
    stale: Sequence[PlannedMutant], run: MatrixRun, cache_path: Path
) -> dict[str, tuple[str, list[KillRow]]]:
    finished: dict[str, tuple[str, list[KillRow]]] = {}
    lock = threading.Lock()

    def run_and_keep(plan: PlannedMutant) -> None:
        rows = _run_mutant(plan, run)
        if rows is not None:
            with lock:
                finished[plan.mutant] = (plan.stamp, rows)
                _append_cache(cache_path, plan.mutant, plan.stamp, rows)

    with ThreadPoolExecutor(max_workers=run.settings.limits.workers) as pool:
        list(pool.map(run_and_keep, stale))
    return finished


def _validate_mutants_are_imported(plan: PlannedMutant, run: MatrixRun) -> None:
    """mutmut's wrappers raise for the mutant ``fail``, so some test must fail with it; none
    does when an earlier path entry, such as pytest's ``pythonpath``, hides the copy."""
    _validate_tests_pass(plan, run)
    result_by_test = _run_tests(run, FORCED_FAILURE, plan)
    if not _FAILED & set(result_by_test.values()):
        raise MatrixSetupError(
            f"no test failed with {MUTANT_VARIABLE}={FORCED_FAILURE}, so the tests do not import "
            f"{run.package.name} from {run.package.mutated_source}; something earlier on the "
            "path, such as pytest's pythonpath setting, hides it"
        )


def _validate_tests_pass(plan: PlannedMutant, run: MatrixRun) -> None:
    """A test that does not pass with no mutant would count as a kill of every mutant, and a
    test pytest does not reach counts as killed when pytest stops early."""
    recorded, finished = _run_session(run, _NO_MUTANT, plan)
    passed = [test for test in plan.tests if recorded.get(test) == "passed"]
    if finished.exit_code != 0 or len(passed) < len(plan.tests):
        raise MatrixSetupError(
            f"with no mutant, pytest ended with exit code {finished.exit_code} and "
            f"{len(passed)} of the {len(plan.tests)} tests of {plan.mutant} passed, so the "
            "kit cannot tell which test kills a mutant"
        )


def _run_mutant(plan: PlannedMutant, run: MatrixRun) -> list[KillRow] | None:
    """``None`` when the deadline leaves too little time to finish it."""
    if time.monotonic() + plan.timeout_s > run.deadline:
        return None
    result_by_test = _run_tests(run, plan.mutant, plan)
    rows = [KillRow(plan.mutant, test, result) for test, result in result_by_test.items()]
    return [row for row in rows if row.result != "not_run"]


def _run_tests(run: MatrixRun, mutant: str, plan: PlannedMutant) -> dict[str, str]:
    """By planned test. pytest stops before every test when the mutant breaks an import in a
    ``conftest.py``, and each test it did not run then has the result ``error``."""
    recorded, finished = _run_session(run, mutant, plan)
    missing = _decide_missing_result(finished)
    return {test: recorded.get(test, missing) for test in plan.tests}


def _run_session(
    run: MatrixRun, mutant: str, plan: PlannedMutant
) -> tuple[dict[str, str], Finished]:
    with TemporaryDirectory() as folder:
        arguments, records = Path(folder) / "tests.txt", Path(folder) / "runs.jsonl"
        arguments.write_text("\n".join(plan.tests) + "\n", encoding="utf-8")
        finished = run_until(
            _build_pytest_command(run.settings, arguments),
            cwd=run.settings.test_root,
            env=_build_mutant_environment(run, mutant, records),
            deadline=time.monotonic() + plan.timeout_s,
            stdout=subprocess.DEVNULL,
        )
        recorded = {record.test: record.result for record in read_run_records(records)}
    return recorded, finished


def _decide_missing_result(finished: Finished) -> str:
    if finished.is_stopped:
        return "timeout"
    return "not_run" if finished.exit_code in SESSION_RAN else "error"


def _build_pytest_command(settings: Settings, arguments: Path) -> list[str]:
    """``@file`` reads the node ids from a file, as a long list outgrows a command line."""
    return [
        str(settings.python),
        "-m",
        "pytest",
        *settings.pytest_args,
        *build_root_arguments(settings),
        "-p",
        PLUGIN,
        f"@{arguments}",
    ]


def _build_mutant_environment(run: MatrixRun, mutant: str, records: Path) -> dict[str, str]:
    """The mutated copy goes first on the path, so every test, of any package or level,
    imports it in place of the installed source."""
    variables = {MUTANT_VARIABLE: mutant, RECORD_PATH_VARIABLE: str(records)}
    first = [run.package.mutated_source.resolve(), *run.settings.import_paths]
    return build_environment(first, variables)


def _load_cache(path: Path) -> dict[str, tuple[str, list[KillRow]]]:
    """A later line for a mutant replaces an earlier one, as a run appends as it goes."""
    return {
        entry["mutant"]: (entry["stamp"], [KillRow(**row) for row in entry["rows"]])
        for entry in iterate_jsonl(path)
    }


def _append_cache(path: Path, mutant: str, stamp: str, rows: Sequence[KillRow]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as sink:
        sink.write(json.dumps(_build_cache_entry(mutant, stamp, rows)) + "\n")


def _save_cache(path: Path, entries: Mapping[str, tuple[str, list[KillRow]]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        json.dumps(_build_cache_entry(mutant, *entry)) + "\n" for mutant, entry in entries.items()
    ]
    path.write_text("".join(lines), encoding="utf-8")


def _build_cache_entry(mutant: str, stamp: str, rows: Sequence[KillRow]) -> dict[str, object]:
    return {"mutant": mutant, "stamp": stamp, "rows": [row.__dict__ for row in rows]}
