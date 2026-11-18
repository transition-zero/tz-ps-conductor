from __future__ import annotations

import subprocess
from collections.abc import Sequence
from pathlib import Path

from .files import COVERAGE_FILE, RUNS_FILE
from .processes import build_environment
from .pytest_plugin import RECORD_PATH_VARIABLE
from .settings import Settings

PLUGIN = "mutation_kit.pytest_plugin"

# coverage.py writes its data file where this names, its own SQLite database.
_DATA_FILE_VARIABLE = "COVERAGE_FILE"

# coverage.py defaults to sys.monitoring on Python 3.14, which records a line only the
# first time it runs in the process, so a later test that runs it gets no context.
# pytest-cov's --cov-context switches contexts by hand, which coverage.py does not count
# as dynamic contexts, so it does not fall back to the C tracer on its own.
_CORE_VARIABLE = "COVERAGE_CORE"
_CORE_RECORDING_EVERY_TEST = "ctrace"


def run_coverage(settings: Settings, output: Path, pytest_arguments: Sequence[str]) -> int:
    """Answers pytest's exit code. A test that fails here also fails with every mutant, so
    the kill matrix leaves it out. ``pytest_args`` apply, so this run records the tests the
    mutation runs choose, and no other."""
    output.mkdir(parents=True, exist_ok=True)
    runs, data = (output / RUNS_FILE).resolve(), (output / COVERAGE_FILE).resolve()
    runs.unlink(missing_ok=True)
    variables = {
        RECORD_PATH_VARIABLE: str(runs),
        _DATA_FILE_VARIABLE: str(data),
        _CORE_VARIABLE: _CORE_RECORDING_EVERY_TEST,
    }
    return subprocess.run(
        [str(settings.python), "-m", "pytest", *settings.test_paths, *settings.pytest_args]
        + [*build_root_arguments(settings), *settings.coverage_args]
        + ["--cov-context=test", "--cov-report=", "-p", PLUGIN]
        + [*pytest_arguments],
        cwd=settings.test_root,
        env=build_environment(settings.import_paths, variables),
    ).returncode


def list_coverage_shards(count: int) -> list[dict[str, str]]:
    """One entry for each part: the name of its artifact, and the pytest option that keeps
    that part. A run of one part passes no option, so a project whose pytest has no
    ``--shard`` option still runs the whole suite."""
    if count == 1:
        return [{"name": "1", "pytest": ""}]
    return [
        {"name": str(part), "pytest": f"--shard={part}/{count}"} for part in range(1, count + 1)
    ]


def build_root_arguments(settings: Settings) -> list[str]:
    """pytest otherwise takes its root from the tests it is given, so a set of one member's
    tests would take that member's folder, name each test from there and miss the conftest
    files above it."""
    root = str(settings.test_root)
    return ["--rootdir", root, "--confcutdir", root]
