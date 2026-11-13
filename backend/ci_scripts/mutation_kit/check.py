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


class CheckError(Exception):
    pass


def list_failures_under_mutmut(package: Package, settings: Settings) -> list[RunRecord]:
    """The tests that fail when the suite runs as mutmut's stats run runs it, from its copy
    of the package, so a fault in the set-up shows before a long run."""
    generate_mutants(package, settings)
    with TemporaryDirectory() as folder:
        records = Path(folder) / "runs.jsonl"
        completed = subprocess.run(
            _build_command(package, settings),
            cwd=package.mutants,
            stdout=subprocess.DEVNULL,
            env=build_environment(
                [package.mutated_source.resolve(), *settings.import_paths],
                {MUTANT_VARIABLE: _STATS_RUN, RECORD_PATH_VARIABLE: str(records)},
            ),
        )
        if completed.returncode not in SESSION_RAN:
            raise CheckError(
                f"pytest ended with exit code {completed.returncode} in {package.mutants}, "
                "so it ran no test whose failure could be listed"
            )
        return [record for record in read_run_records(records) if record.result in _FAILED]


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
    pytest = [str(settings.python), "-m", "pytest", "-q", *settings.pytest_args, *ignored]
    return [*pytest, "--rootdir=.", "-p", PLUGIN, *package.tests]
