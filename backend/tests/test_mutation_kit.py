from __future__ import annotations

import importlib
import importlib.metadata
import json
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

pytestmark = pytest.mark.mutation_kit

_SETTINGS = BACKEND / "mutation.toml"

_RUNS_MUTMUT = pytest.mark.skipif(
    sys.platform == "win32", reason="mutmut refuses Windows; the mutation workflow runs on Linux"
)

_SOURCE = """
def add(left, right):
    return left + right


def clamp(value, low, high):
    if value < low:
        return low
    if value > high:
        return high
    return value


def describe(value):
    if value < 0:
        return "negative"
    return "positive"


def double(value):
    return value * 2
"""

_UNIT_TESTS = """
import pytest

from calc.maths import add, clamp


def test_add():
    assert add(2, 3) == 5


def test_clamp_keeps_a_value_inside():
    assert clamp(5, 0, 10) is not None


@pytest.mark.inspects_code
def test_add_keeps_its_name():
    assert add.__name__ == "add"
"""

_DESCRIBE_TESTS = """
from calc.maths import describe


def test_describe_names_a_positive_value():
    assert describe(5) == "positive"
"""

_FEATURE = """
Feature: Sums
  Scenario: A sum reads as written
    When one and one are added
    Then the sum is two
"""

_SCENARIO_TESTS = """
from pytest_bdd import scenarios, then, when

from calc.maths import add

scenarios("features/sums.feature")


@when("one and one are added", target_fixture="total")
def _():
    return add(1, 1)


@then("the sum is two")
def _(total):
    assert total == 2
"""


def _load_kit(name: str) -> ModuleType:
    sys.path.insert(0, str(BACKEND))
    try:
        return importlib.import_module(f"ci_scripts.mutation_kit.{name}")
    finally:
        sys.path.remove(str(BACKEND))


def _write_project(
    root: Path, *, extra_tests: str = "", matrix_minutes: float = 10, pytest_config: str = ""
) -> Path:
    (root / "src" / "calc").mkdir(parents=True)
    (root / "src" / "calc" / "__init__.py").write_text("")
    (root / "src" / "calc" / "maths.py").write_text(_SOURCE.lstrip())
    (root / "tests").mkdir()
    (root / "tests" / "test_unit.py").write_text(_UNIT_TESTS + extra_tests)
    (root / "tests" / "test_describe.py").write_text(_DESCRIBE_TESTS)
    (root / "tests" / "test_scenario.py").write_text(_SCENARIO_TESTS)
    (root / "tests" / "features").mkdir()
    (root / "tests" / "features" / "sums.feature").write_text(_FEATURE)
    pytest_section = f'[tool.pytest.ini_options]\nmarkers = ["inspects_code: x"]\n{pytest_config}\n'
    (root / "pyproject.toml").write_text(pytest_section)
    path = os.pathsep.join([str(Path(sys.executable).parent), os.environ["PATH"]])
    # JSON's escapes are TOML's, and a Windows path holds backslashes.
    path_variable = json.dumps(f"PATH={path}")
    settings = root / "mutation.toml"
    settings.write_text(
        f"""
[run]
command = ["env", {path_variable}]
install = "true"
workers = 2
mutmut_minutes = 10
matrix_minutes = {matrix_minutes}

[tests]
root = "."
paths = ["tests"]
import_paths = ["src"]
pytest_args = ["-p", "no:cacheprovider", "-m", "not inspects_code"]
coverage_args = ["--cov=calc"]

[mutation]
equivalents = "equivalents.jsonl"

[[levels]]
name = "unit"
patterns = ["tests/**"]

[[levels]]
name = "scenario"
patterns = ["tests/test_scenario.py"]

[[packages]]
name = "calc"
path = "."
source = "src/"
tests = ["tests/"]
"""
    )
    return settings


# mutmut and the kill matrix each run until the settings' minute limit, so one kit phase
# outlasts a single wait.
_KIT_TIMEOUT_SECONDS = 10 * TIMEOUT_SECONDS


def _run_kit(
    settings: Path, *arguments: str, variables: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    # An inherited `-n` loads xdist into mutmut's forked pytest, which aborts on macOS.
    inherited = {name: value for name, value in os.environ.items() if name != "PYTEST_ADDOPTS"}
    return subprocess.run(
        [sys.executable, "-m", "ci_scripts.mutation_kit", "--settings", str(settings), *arguments],
        cwd=BACKEND,
        env=inherited | (variables or {}),
        capture_output=True,
        text=True,
        check=False,
        timeout=_KIT_TIMEOUT_SECONDS,
    )


def _read_rows(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text().splitlines() if line]


def _run_week(settings: Path, results: Path) -> None:
    for arguments in (
        ("coverage", "--output", str(results / "coverage")),
        ("mutate", "--package", "calc", "--coverage", str(results / "coverage"))
        + ("--output", str(results / "packages" / "calc")),
        ("report", "--coverage", str(results / "coverage"))
        + ("--packages", str(results / "packages"), "--output", str(results / "report")),
    ):
        completed = _run_kit(settings, *arguments)
        assert completed.returncode == 0, completed.stdout + completed.stderr


@pytest.fixture(scope="module")
def report(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("project")
    _run_week(_write_project(root), root / "results")
    return root / "results" / "report"


@pytest.fixture(scope="module")
def mutants(report: Path) -> dict[str, dict[str, Any]]:
    return {row["mutant"]: row for row in _read_rows(report / "mutants.jsonl")}


@_RUNS_MUTMUT
def test_the_report_holds_the_five_files_and_a_summary(report: Path) -> None:
    names = {path.name for path in report.iterdir()}

    assert names == {
        "mutants.jsonl",
        "kills.jsonl",
        "tests.jsonl",
        "coverage.sqlite",
        "run.json",
        "summary.md",
    }


@_RUNS_MUTMUT
def test_a_mutant_no_test_reaches_is_reported_without_tests(
    mutants: dict[str, dict[str, Any]],
) -> None:
    statuses = {row["status"] for name, row in mutants.items() if ".x_double__" in name}

    assert statuses == {"no_tests"}


@_RUNS_MUTMUT
def test_a_weak_assertion_leaves_a_survivor_on_lines_that_run(
    mutants: dict[str, dict[str, Any]],
) -> None:
    survivors = [
        row for name, row in mutants.items() if ".x_clamp__" in name and row["status"] == "survived"
    ]

    assert any(row["is_executed"] for row in survivors)
    assert all(row["lines"] and row["diff"].startswith("--- maths.py:") for row in survivors)


@_RUNS_MUTMUT
def test_a_survivor_on_a_branch_no_test_runs_is_not_executed(
    mutants: dict[str, dict[str, Any]],
) -> None:
    unexecuted = [
        row for name, row in mutants.items() if ".x_describe__" in name and not row["is_executed"]
    ]

    # Line 15 returns "negative", which describe(5) never reaches.
    assert unexecuted
    assert all(row["lines"] == [15] for row in unexecuted)


@_RUNS_MUTMUT
def test_the_matrix_names_every_test_that_kills_a_mutant(report: Path) -> None:
    rows = _read_rows(report / "kills.jsonl")
    killers = {
        (row["mutant"].rpartition(".")[2].rpartition("__")[0], row["test"])
        for row in rows
        if row["result"] == "failed"
    }

    assert ("x_add", "tests/test_unit.py::test_add") in killers
    assert ("x_add", "tests/test_scenario.py::test_a_sum_reads_as_written") in killers


@_RUNS_MUTMUT
def test_a_test_takes_the_highest_level_that_matches_it(report: Path) -> None:
    levels = {row["test"]: row["level"] for row in _read_rows(report / "tests.jsonl")}

    assert levels["tests/test_unit.py::test_add"] == "unit"
    assert levels["tests/test_scenario.py::test_a_sum_reads_as_written"] == "scenario"


@_RUNS_MUTMUT
def test_a_scenario_names_its_feature_file(report: Path) -> None:
    features = {row["test"]: row["feature"] for row in _read_rows(report / "tests.jsonl")}

    assert (
        features["tests/test_scenario.py::test_a_sum_reads_as_written"]
        == "tests/features/sums.feature"
    )
    assert features["tests/test_unit.py::test_add"] is None


@_RUNS_MUTMUT
def test_a_package_whose_planned_mutants_all_have_rows_is_complete(report: Path) -> None:
    run = json.loads((report / "run.json").read_text())

    assert run["levels"] == ["unit", "scenario"]
    assert run["packages"]["calc"]["is_complete"] is True


@_RUNS_MUTMUT
def test_a_second_run_with_no_time_for_the_matrix_keeps_the_rows_it_cached(
    tmp_path: Path,
) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_week(settings, tmp_path / "first")
    text = settings.read_text().replace("matrix_minutes = 10", "matrix_minutes = 0")
    settings.write_text(text)

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    first = _read_rows(tmp_path / "first" / "report" / "kills.jsonl")
    second = _read_rows(tmp_path / "second" / "report" / "kills.jsonl")
    assert first and second == first


@_RUNS_MUTMUT
def test_an_equivalent_mutant_in_the_register_is_reported_as_equivalent(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_week(settings, tmp_path / "first")
    survivor = next(
        row["mutant"]
        for row in _read_rows(tmp_path / "first" / "report" / "mutants.jsonl")
        if row["status"] == "survived"
    )
    (tmp_path / "equivalents.jsonl").write_text(
        json.dumps({"mutant": survivor, "reason": "x"}) + "\n"
    )

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    rows = _read_rows(tmp_path / "second" / "report" / "mutants.jsonl")
    assert {row["status"] for row in rows if row["mutant"] == survivor} == {"equivalent"}


@_RUNS_MUTMUT
def test_check_names_a_test_that_fails_only_under_mutmut(tmp_path: Path) -> None:
    # Arrange
    names_test = """

def test_the_module_holds_only_its_own_names():
    import calc.maths
    assert not [name for name in vars(calc.maths) if name.startswith("x")]
"""
    settings = _write_project(tmp_path, extra_tests=names_test)

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode == 1
    assert "tests/test_unit.py::test_the_module_holds_only_its_own_names" in completed.stdout
    assert "1 failed" in completed.stdout
    assert not (tmp_path / "setup.cfg").exists()


@_RUNS_MUTMUT
def test_check_names_a_test_that_fails_only_in_mutmuts_stats_run(tmp_path: Path) -> None:
    # Arrange
    stats_test = """

def test_runs_outside_the_stats_run():
    import os
    assert os.environ.get("MUTANT_UNDER_TEST") != "stats"
"""
    settings = _write_project(tmp_path, extra_tests=stats_test)

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode == 1
    assert "tests/test_unit.py::test_runs_outside_the_stats_run" in completed.stdout


@_RUNS_MUTMUT
def test_check_refuses_a_run_that_fails_with_no_failing_test(tmp_path: Path) -> None:
    # Arrange
    forced_failure = """
def pytest_sessionfinish(session, exitstatus):
    session.exitstatus = 1
"""
    settings = _write_project(tmp_path)
    (tmp_path / "tests" / "conftest.py").write_text(forced_failure.lstrip())

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode != 0
    assert "recorded no failing test" in completed.stderr
    assert "no test fails under mutmut" not in completed.stdout


@_RUNS_MUTMUT
def test_check_names_a_test_file_that_cannot_be_imported(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    (tmp_path / "tests" / "test_broken.py").write_text("import calc.absent\n")

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert "calc: 1 tests fail under mutmut" in completed.stdout
    assert "tests/test_broken.py" in completed.stdout.rpartition("short test summary")[2]
    assert "whose failure could be listed" not in completed.stderr


_TABLE_READER = """
from pathlib import Path


def read_table():
    return (Path(__file__).parent / "table.json").read_text()
"""


def _write_table(root: Path, value: str) -> None:
    (root / "src" / "calc" / "table.py").write_text(_TABLE_READER.lstrip())
    (root / "src" / "calc" / "table.json").write_text(value)
    (root / "tests" / "test_table.py").write_text(
        f"from calc.table import read_table\n\n\ndef test_the_table_holds_its_value():\n"
        f"    assert read_table() == {value!r}\n"
    )


def _read_copied_table(root: Path) -> str:
    return (root / "mutants" / "src" / "calc" / "table.json").read_text()


@_RUNS_MUTMUT
def test_check_reads_a_data_file_changed_since_the_last_run(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _write_table(tmp_path, '"first"')
    first = _run_kit(settings, "check")
    assert first.returncode == 0, first.stdout + first.stderr
    _write_table(tmp_path, '"second"')

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert _read_copied_table(tmp_path) == '"second"'


@_RUNS_MUTMUT
def test_a_run_reads_a_data_file_changed_since_the_last_run(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _write_table(tmp_path, '"first"')
    _run_week(settings, tmp_path / "first")
    _write_table(tmp_path, '"second"')

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    assert _read_copied_table(tmp_path) == '"second"'


@_RUNS_MUTMUT
def test_a_mutant_that_breaks_an_import_in_a_conftest_errors_every_test_it_plans(
    tmp_path: Path,
) -> None:
    # Arrange
    double_test = """

def test_double_answers():
    from calc.maths import double
    assert double(2) is not None
"""
    settings = _write_project(tmp_path, extra_tests=double_test)
    maths = tmp_path / "src" / "calc" / "maths.py"
    maths.write_text(maths.read_text() + "\nassert double(1) == 2\n")
    (tmp_path / "tests" / "conftest.py").write_text("import calc.maths  # noqa: F401\n")

    # Act
    _run_week(settings, tmp_path / "results")

    # Assert
    rows = _read_rows(tmp_path / "results" / "report" / "kills.jsonl")
    results = {row["result"] for row in rows if ".x_double__" in row["mutant"]}
    assert results == {"error"}


@_RUNS_MUTMUT
def test_a_mutant_whose_tests_have_a_pytest_config_of_their_own_keeps_its_rows(
    tmp_path: Path,
) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    member = tmp_path / "tests" / "member"
    member.mkdir()
    (tmp_path / "tests" / "test_describe.py").rename(member / "test_describe.py")
    (member / "pyproject.toml").write_text(
        '[tool.pytest.ini_options]\nmarkers = ["inspects_code: x"]\n'
    )

    # Act
    _run_week(settings, tmp_path / "results")

    # Assert
    rows = _read_rows(tmp_path / "results" / "report" / "kills.jsonl")
    tests = {row["test"] for row in rows if ".x_describe__" in row["mutant"]}
    assert tests == {"tests/member/test_describe.py::test_describe_names_a_positive_value"}


@_RUNS_MUTMUT
def test_a_pytest_pythonpath_that_hides_the_mutants_stops_the_matrix(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path, pytest_config='pythonpath = ["src"]')
    results = tmp_path / "results"
    assert _run_kit(settings, "coverage", "--output", str(results / "coverage")).returncode == 0

    # Act
    completed = _run_kit(
        settings,
        *("mutate", "--package", "calc", "--coverage", str(results / "coverage")),
        *("--output", str(results / "packages" / "calc")),
    )

    # Assert
    assert completed.returncode != 0
    assert "pythonpath setting, hides it" in completed.stderr


@_RUNS_MUTMUT
def test_a_matrix_that_cannot_find_the_tests_of_the_coverage_run_stops(tmp_path: Path) -> None:
    # Arrange
    renaming_conftest = """
import os

import pytest


@pytest.fixture(autouse=True, params=[os.environ.get("COVERAGE_CORE", "unset")])
def core(request):
    return request.param
"""
    settings = _write_project(tmp_path)
    (tmp_path / "tests" / "conftest.py").write_text(renaming_conftest)
    results = tmp_path / "results"
    assert _run_kit(settings, "coverage", "--output", str(results / "coverage")).returncode == 0

    # Act
    completed = _run_kit(
        settings,
        *("mutate", "--package", "calc", "--coverage", str(results / "coverage")),
        *("--output", str(results / "packages" / "calc")),
    )

    # Assert
    assert completed.returncode != 0
    assert "cannot tell which test kills a mutant" in completed.stderr


@_RUNS_MUTMUT
def test_a_matrix_whose_tests_fail_with_no_mutant_stops(tmp_path: Path) -> None:
    # Arrange
    matrix_only_conftest = """
import os

import pytest


@pytest.fixture(autouse=True)
def passes_outside_the_matrix():
    assert "MUTATION_KIT_RECORD" not in os.environ or "COVERAGE_CORE" in os.environ
"""
    settings = _write_project(tmp_path)
    (tmp_path / "tests" / "conftest.py").write_text(matrix_only_conftest)
    results = tmp_path / "results"
    assert _run_kit(settings, "coverage", "--output", str(results / "coverage")).returncode == 0

    # Act
    completed = _run_kit(
        settings,
        *("mutate", "--package", "calc", "--coverage", str(results / "coverage")),
        *("--output", str(results / "packages" / "calc")),
    )

    # Assert
    assert completed.returncode != 0
    assert "cannot tell which test kills a mutant" in completed.stderr


def test_the_backend_settings_name_every_package_but_the_test_fixtures() -> None:
    settings = _load_kit("settings").load_settings(_SETTINGS)

    listed = {package.path for package in settings.packages}
    members = {path for path in (BACKEND / "libs").iterdir() if path.name != "tz_ps_testing"}
    assert listed == members | {BACKEND}


def test_every_file_the_backend_settings_name_exists() -> None:
    settings = _load_kit("settings").load_settings(_SETTINGS)

    named = [
        package.path / path
        for package in settings.packages
        for path in (package.source, *package.tests, *package.ignore_tests)
    ]
    assert [path for path in named if not path.exists()] == []


def test_a_key_the_settings_do_not_know_is_refused(tmp_path: Path) -> None:
    settings = _write_project(tmp_path)
    settings.write_text(settings.read_text().replace("workers = 2", "workers = 2\nworker = 3"))
    kit = _load_kit("settings")

    with pytest.raises(kit.SettingsError, match="unknown keys: worker"):
        kit.load_settings(settings)


@pytest.mark.parametrize(
    ("phases", "result"),
    [
        ({"setup": "passed", "call": "passed", "teardown": "passed"}, "passed"),
        ({"setup": "passed", "call": "failed", "teardown": "passed"}, "failed"),
        ({"setup": "failed"}, "error"),
        ({"setup": "passed", "call": "passed", "teardown": "failed"}, "error"),
        ({"setup": "skipped"}, "skipped"),
        ({"collect": "failed"}, "error"),
    ],
)
def test_the_phases_of_a_test_reduce_to_one_result(
    tmp_path: Path, phases: dict[str, str], result: str
) -> None:
    path = tmp_path / "runs.jsonl"
    path.write_text(
        "".join(
            json.dumps(
                {"test": "t", "when": when, "outcome": outcome, "duration_s": 0.0, "message": None}
            )
            + "\n"
            for when, outcome in phases.items()
        )
    )

    [record] = _load_kit("records").read_run_records(path)

    assert record.result == result


def _list_statuses(results: Path, function: str) -> set[str]:
    rows = _read_rows(results / "report" / "mutants.jsonl")
    return {row["status"] for row in rows if f".{function}__" in row["mutant"]}


@_RUNS_MUTMUT
def test_a_test_the_mutation_runs_leave_out_is_left_out_of_the_coverage_run(
    report: Path,
) -> None:
    tests = {row["test"] for row in _read_rows(report / "tests.jsonl")}

    assert "tests/test_unit.py::test_add_keeps_its_name" not in tests
    assert "tests/test_unit.py::test_add" in tests


@_RUNS_MUTMUT
def test_each_package_records_the_mutmut_version_it_ran(report: Path) -> None:
    progress = json.loads((report.parent / "packages" / "calc" / "package.json").read_text())

    assert progress["mutmut"] == importlib.metadata.version("mutmut")


@_RUNS_MUTMUT
def test_a_module_renamed_between_two_runs_is_reported_under_its_new_name(
    tmp_path: Path,
) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_week(settings, tmp_path / "first")
    (tmp_path / "src" / "calc" / "maths.py").rename(tmp_path / "src" / "calc" / "arith.py")
    for test_file in (tmp_path / "tests").glob("test_*.py"):
        test_file.write_text(test_file.read_text().replace("calc.maths", "calc.arith"))

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    rows = _read_rows(tmp_path / "second" / "report" / "mutants.jsonl")
    assert {row["file"] for row in rows} == {"src/calc/arith.py"}


@_RUNS_MUTMUT
def test_a_removed_test_leaves_no_kill_behind(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_week(settings, tmp_path / "first")
    assert "killed" in _list_statuses(tmp_path / "first", "x_describe")
    (tmp_path / "tests" / "test_describe.py").write_text("from calc.maths import describe\n")

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    assert _list_statuses(tmp_path / "second", "x_describe") == {"no_tests"}


@_RUNS_MUTMUT
def test_a_deleted_test_file_leaves_no_kill_behind(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_week(settings, tmp_path / "first")
    (tmp_path / "tests" / "test_describe.py").unlink()

    # Act
    _run_week(settings, tmp_path / "second")

    # Assert
    assert _list_statuses(tmp_path / "second", "x_describe") == {"no_tests"}


@_RUNS_MUTMUT
def test_mutate_fails_when_mutmut_cannot_run_the_suite(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path, extra_tests="\n\ndef test_broken():\n    assert False\n")
    results = tmp_path / "results"
    assert _run_kit(settings, "coverage", "--output", str(results / "coverage")).returncode == 0

    # Act
    completed = _run_kit(
        settings,
        *("mutate", "--package", "calc", "--coverage", str(results / "coverage")),
        *("--output", str(results / "packages" / "calc")),
    )

    # Assert
    assert completed.returncode != 0


@_RUNS_MUTMUT
def test_the_kit_keeps_pytest_addopts_out_of_the_pytests_it_starts(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    variables = {"PYTEST_ADDOPTS": "--no-such-option"}
    coverage = tmp_path / "coverage"

    # Act
    covered = _run_kit(settings, "coverage", "--output", str(coverage), variables=variables)
    mutated = _run_kit(
        settings,
        *("mutate", "--package", "calc", "--coverage", str(coverage)),
        *("--output", str(tmp_path / "calc")),
        variables=variables,
    )

    # Assert
    assert covered.returncode == 0, covered.stdout + covered.stderr
    assert mutated.returncode == 0, mutated.stdout + mutated.stderr


@_RUNS_MUTMUT
def test_check_refuses_a_session_that_runs_no_test(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    (tmp_path / "empty").mkdir()
    settings.write_text(settings.read_text().replace('tests = ["tests/"]', 'tests = ["empty/"]'))

    # Act
    completed = _run_kit(settings, "check")

    # Assert
    assert completed.returncode != 0
    assert "no test fails under mutmut" not in completed.stdout


def test_the_coverage_run_gives_pytest_the_arguments_after_the_double_dash(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)

    # Act
    _run_coverage(settings, tmp_path / "coverage", "-k", "describe")

    # Assert
    assert _read_results(tmp_path / "coverage") == {
        "tests/test_describe.py::test_describe_names_a_positive_value": "passed"
    }


def test_the_shards_combined_record_what_one_whole_run_records(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_coverage(settings, tmp_path / "whole")
    _run_coverage(settings, tmp_path / "shards" / "1", "-k", "unit")
    _run_coverage(settings, tmp_path / "shards" / "2", "-k", "not unit")

    # Act
    completed = _combine(tmp_path, expect=2)

    # Assert
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert _read_results(tmp_path / "combined") == _read_results(tmp_path / "whole")
    source = (tmp_path / "src" / "calc" / "maths.py").resolve()
    every_line = range(1, len(_SOURCE.splitlines()) + 1)
    assert _map_tests_by_line(tmp_path / "combined", source, every_line) == _map_tests_by_line(
        tmp_path / "whole", source, every_line
    )


# The plan job runs before the project is installed, so it may import only the standard
# library; a finder that refuses every other module proves it.
_PLAN_SCRIPT = """
import sys


class _RefuseEveryInstalledModule:
    def find_spec(self, name, path=None, target=None):
        root = name.partition(".")[0]
        if root in sys.stdlib_module_names or root in ("ci_scripts", "mutation_kit"):
            return None
        raise ImportError(name + " is not installed")


sys.meta_path.insert(0, _RefuseEveryInstalledModule())

from ci_scripts.mutation_kit.__main__ import main

sys.exit(main(["--settings", sys.argv[1], "plan"]))
"""


def test_plan_runs_with_nothing_installed(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    settings.write_text(
        settings.read_text().replace("workers = 2", "workers = 2\ncoverage_shards = 3")
    )

    # Act
    completed = subprocess.run(
        [sys.executable, "-c", _PLAN_SCRIPT, str(settings)],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
    )

    # Assert
    assert completed.returncode == 0, completed.stdout + completed.stderr
    lines = dict(line.split("=", 1) for line in completed.stdout.splitlines() if "=" in line)
    assert json.loads(lines["shards"]) == [
        {"name": "1", "pytest": "--shard=1/3"},
        {"name": "2", "pytest": "--shard=2/3"},
        {"name": "3", "pytest": "--shard=3/3"},
    ]
    assert lines["shard_count"] == "3"


def test_plan_gives_one_part_no_shard_option(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)

    # Act
    completed = _run_kit(settings, "plan")

    # Assert
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert 'shards=[{"name": "1", "pytest": ""}]' in completed.stdout
    assert "shard_count=1" in completed.stdout


def test_combine_refuses_a_folder_that_holds_no_shard(tmp_path: Path) -> None:
    # Arrange
    _write_project(tmp_path)
    (tmp_path / "shards").mkdir()

    # Act
    completed = _combine(tmp_path, expect=4)

    # Assert
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert "holds no coverage run to combine" in completed.stderr
    assert not (tmp_path / "combined" / "coverage.sqlite").exists()


def test_combine_refuses_fewer_parts_than_the_run_expects(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_coverage(settings, tmp_path / "shards" / "1", "-k", "unit")

    # Act
    completed = _combine(tmp_path, expect=2)

    # Assert
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert "holds 1 of the 2 parts of the suite" in completed.stderr
    assert not (tmp_path / "combined" / "coverage.sqlite").exists()


def test_combine_refuses_a_part_that_holds_no_coverage_database(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_coverage(settings, tmp_path / "shards" / "1", "-k", "unit")
    _run_coverage(settings, tmp_path / "shards" / "2", "-k", "not unit")
    (tmp_path / "shards" / "2" / "coverage.sqlite").unlink()

    # Act
    completed = _combine(tmp_path, expect=2)

    # Assert
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert "holds no coverage.sqlite" in completed.stderr
    assert not (tmp_path / "combined" / "coverage.sqlite").exists()


def test_combine_keeps_an_earlier_result_when_it_refuses_a_part(tmp_path: Path) -> None:
    # Arrange
    settings = _write_project(tmp_path)
    _run_coverage(settings, tmp_path / "combined")
    earlier = (tmp_path / "combined" / "coverage.sqlite").read_bytes()
    _run_coverage(settings, tmp_path / "shards" / "1", "-k", "unit")
    (tmp_path / "shards" / "1" / "test-runs.jsonl").unlink()

    # Act
    completed = _combine(tmp_path, expect=1)

    # Assert
    assert completed.returncode == 1, completed.stdout + completed.stderr
    assert (tmp_path / "combined" / "coverage.sqlite").read_bytes() == earlier


def _combine(root: Path, *, expect: int) -> subprocess.CompletedProcess[str]:
    return _run_kit(
        root / "mutation.toml",
        "combine",
        "--shards",
        str(root / "shards"),
        "--expect",
        str(expect),
        "--output",
        str(root / "combined"),
    )


def _run_coverage(settings: Path, output: Path, *pytest_arguments: str) -> None:
    arguments = ("coverage", "--output", str(output), "--", *pytest_arguments)
    completed = _run_kit(settings, *arguments)
    assert completed.returncode == 0, completed.stdout + completed.stderr


def _read_results(coverage: Path) -> dict[str, str]:
    records = _load_kit("records").read_run_records(coverage / "test-runs.jsonl")
    return {record.test: record.result for record in records}


def _map_tests_by_line(coverage: Path, source: Path, lines: range) -> dict[int, set[str]]:
    tests = _load_kit("coverage_map").CoverageMap(coverage / "coverage.sqlite")
    return {line: tests.list_tests_running(source, [line]) for line in lines}
