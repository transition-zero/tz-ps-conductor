from __future__ import annotations

import subprocess
from collections import defaultdict
from collections.abc import Sequence
from pathlib import Path
from tempfile import TemporaryDirectory

from .coverage_run import PLUGIN
from .matrix import MUTANT_VARIABLE, SESSION_RAN
from .mutmut_runner import generate_mutants
from .processes import build_environment
from .pytest_plugin import RECORD_PATH_VARIABLE
from .records import RunRecord, read_run_records
from .settings import Package, Settings

_FAILED = {"failed", "error"}
# mutmut's first run, in which each wrapper also records the function it wraps.
_STATS_RUN = "stats"
# pytest's exit code when a test file cannot be imported; the kit's plugin records that
# error as a failure of the file, so the failures still name the fault.
_COLLECTION_ERROR = 2
_JUDGED = SESSION_RAN | {_COLLECTION_ERROR}


class CheckError(Exception):
    pass


def list_failures_under_mutmut(package: Package, settings: Settings) -> list[RunRecord]:
    """The tests that fail when the package's whole suite runs from mutmut's copy, in the
    environment of mutmut's stats run."""
    generate_mutants(package, settings)
    with TemporaryDirectory() as folder:
        records = Path(folder) / "runs.jsonl"
        exit_code = _run_suite(package, settings, records)
        failures = [record for record in read_run_records(records) if record.result in _FAILED]
        _validate_pytest_judged_the_tests(exit_code, package, failures)
        return failures


def _run_suite(package: Package, settings: Settings, records: Path) -> int:
    """pytest writes to this process's own output, because mutmut loses a forked child's."""
    completed = subprocess.run(
        _build_command(package, settings),
        cwd=package.mutants,
        env=build_environment(
            [package.mutated_source.resolve(), *settings.import_paths],
            {MUTANT_VARIABLE: _STATS_RUN, RECORD_PATH_VARIABLE: str(records)},
        ),
    )
    return completed.returncode


def _validate_pytest_judged_the_tests(
    exit_code: int, package: Package, failures: Sequence[RunRecord]
) -> None:
    if exit_code not in _JUDGED:
        raise CheckError(
            f"pytest ended with exit code {exit_code} in {package.mutants}, "
            "so it ran no test whose failure could be listed"
        )
    if exit_code != 0 and not failures:
        raise CheckError(
            f"pytest ended with exit code {exit_code} in {package.mutants} and recorded "
            "no failing test, so the fault is in the run itself, not in a test"
        )


def describe_failures(package: Package, failures: Sequence[RunRecord]) -> str:
    if not failures:
        return f"{package.name}: no test fails under mutmut"
    tests_by_message: dict[str, list[str]] = defaultdict(list)
    for failure in failures:
        tests_by_message[failure.message or "(no message)"].append(failure.test)
    lines = [f"{package.name}: {len(failures)} tests fail under mutmut"]
    for message, tests in sorted(tests_by_message.items(), key=lambda item: -len(item[1])):
        lines.append(f"  {len(tests)} x {message[:200]}")
        lines.extend(f"      {test}" for test in sorted(tests))
    return "\n".join(lines)


def _build_command(package: Package, settings: Settings) -> list[str]:
    ignored = [f"--ignore={path}" for path in package.ignore_tests]
    # -v, so each result reaches the log as it happens: a run the job's clock stops would
    # print nothing of pytest's own final summary.
    pytest = [str(settings.python), "-m", "pytest", "-v", *settings.pytest_args, *ignored]
    return [*pytest, "--rootdir=.", "-p", PLUGIN, *package.tests]
