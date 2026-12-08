import re
import shlex
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import yaml
from tz_ps_testing.paths import BACKEND, REPOSITORY

_SUITE = "tests/test_python_versions.py"
_WORKFLOWS = REPOSITORY / ".github" / "workflows"
_BACKEND_TESTS = _WORKFLOWS / "backend-tests.yml"
_CALLS_BACKEND_TESTS = "./.github/workflows/backend-tests.yml"
_CALLS_READS_THE_LAST_RELEASE_DATA = "./.github/workflows/backend-reads-the-last-release-data.yml"
_PYTEST_ARGS = re.compile(r"uv run pytest(?P<args>.*?) -n logical")


def _collect(*arguments: str) -> list[str]:
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider"]
        + list(arguments),
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=True,
    )
    return [line for line in result.stdout.splitlines() if "::" in line]


def test_the_shards_of_a_suite_together_collect_each_of_its_tests_once() -> None:
    # Arrange
    whole = _collect(_SUITE)

    # Act
    first = _collect(_SUITE, "--shard=1/2")
    second = _collect(_SUITE, "--shard=2/2")

    # Assert
    assert first
    assert second
    assert sorted(first + second) == sorted(whole)


def _load_workflow(workflow: str) -> dict[Any, Any]:
    """The `on` key reads back as the boolean True, because YAML 1.1 reads `on` as a
    boolean."""
    document: dict[Any, Any] = yaml.safe_load((_WORKFLOWS / workflow).read_text(encoding="utf-8"))
    return document


def _load_jobs(workflow: str) -> dict[str, Any]:
    jobs: dict[str, Any] = _load_workflow(workflow)["jobs"]
    return jobs


def _find_the_callers(called: str) -> list[tuple[str, str]]:
    """Every workflow file is read, so a `uses:` added anywhere fails the test that says
    one caller runs this workflow."""
    return sorted(
        (workflow.name, name)
        for workflow in sorted(_WORKFLOWS.glob("*.yml"))
        for name, job in _load_jobs(workflow.name).items()
        if job.get("uses") == called
    )


def _read_pytest_arguments(job: dict[str, Any]) -> list[str]:
    [run] = [str(step["run"]) for step in job["steps"] if "pytest" in step.get("run", "")]
    match = _PYTEST_ARGS.search(run)
    assert match is not None, run
    return shlex.split(match["args"])


def _list_ci_selections() -> dict[str, list[str]]:
    """The pytest selection of each job backend-tests.yml runs on the nightly's leg with
    Calliope, and of the weekly kit tests; bdd-postgresql runs the scenarios again on
    another warehouse, so it is no shard."""
    jobs = _load_jobs("backend-tests.yml")
    selections = {
        f"test {suite}": shlex.split(suite) for suite in jobs["test"]["strategy"]["matrix"]["suite"]
    }
    for name in ["bdd-git-sqlite", "calliope", "memory"]:
        selections[name] = _read_pytest_arguments(jobs[name])
    selections["kit-tests"] = _read_pytest_arguments(_load_jobs("mutation-tests.yml")["kit-tests"])
    return selections


def test_the_ci_shards_together_collect_each_test_of_the_suite_once() -> None:
    # Arrange
    selections = _list_ci_selections()

    # Act
    with ThreadPoolExecutor() as pool:
        whole = pool.submit(_collect)
        collecting = {
            name: pool.submit(_collect, *arguments) for name, arguments in selections.items()
        }
        shards = {name: future.result() for name, future in collecting.items()}

    # Assert
    assert all(shards.values()), shards.keys()
    assert sorted(test for tests in shards.values() for test in tests) == sorted(whole.result())


def _list_inputs(workflow: str, name: str) -> list[object]:
    return [
        job["with"].get(name, False)
        for job in _load_jobs(workflow).values()
        if job.get("uses") == _CALLS_BACKEND_TESTS
    ]


def test_only_the_nightly_runs_the_memory_tests() -> None:
    # Act
    memory = _load_jobs("backend-tests.yml")["memory"]

    # Assert
    assert memory["if"] == "inputs.memory"
    assert _list_inputs("backend.yml", "memory") == [False, False, False]
    assert _list_inputs("nightly-release.yml", "memory") == [True, True, True]


def test_only_the_nightly_reads_a_root_the_last_release_filled() -> None:
    """The job installs the last release's wheel, which costs minutes, so no pull request
    runs it and only the nightly does (owner, 2026-12-03). It has a workflow of its own, so
    no caller can turn it on by accident."""
    # Act
    callers = _find_the_callers(_CALLS_READS_THE_LAST_RELEASE_DATA)

    # Assert
    assert list(_load_jobs("backend-reads-the-last-release-data.yml")) == [
        "reads-the-last-release-data"
    ]
    assert callers == [("nightly-release.yml", "reads-the-last-release-data")]


def test_the_nightly_release_does_not_wait_on_reading_the_last_release_data() -> None:
    """The seeding runs the release's own code, so a night that cannot fill a root must
    say so without holding tonight's release back."""
    # Act
    jobs = _load_jobs("nightly-release.yml")

    # Assert
    assert "reads-the-last-release-data" not in jobs["build"]["needs"]
    assert "reads-the-last-release-data" in jobs["tracking-issue"]["needs"]
    assert "reads-the-last-release-data" in jobs["alert"]["needs"]


def test_only_a_tenfold_formula_query_regression_stops_the_nightly_release() -> None:
    """A benchmark that could not run measured nothing, so it must not hold a release back.
    The release waits on the verdict job, never on the benchmark itself (owner,
    2026-12-08)."""
    # Act
    jobs = _load_jobs("nightly-release.yml")

    # Assert
    assert "formula-query-benchmark" not in jobs["build"]["needs"]
    assert "formula-query-regression" in jobs["build"]["needs"]
    assert "formula-query-benchmark" in jobs["tracking-issue"]["needs"]
    assert "formula-query-benchmark" in jobs["alert"]["needs"]


def test_the_formula_query_benchmark_has_no_schedule_of_its_own() -> None:
    """The nightly release calls it. A schedule as well would take the self-hosted Mac
    twice a night and halve how far back the thirty-entry history reaches."""
    # Act
    held = _load_workflow("formula-query-benchmark.yml")

    # Assert
    assert "schedule" not in held[True], held[True]
    assert "workflow_call" in held[True]


def test_every_test_in_a_file_named_for_calliope_is_a_calliope_test() -> None:
    # Act
    others = _collect("-m", "not calliope")

    # Assert
    named = [test for test in others if "calliope" in test.partition("::")[0]]
    assert others
    assert named == []


def test_every_calliope_feature_is_tagged_as_a_calliope_test() -> None:
    features = sorted((BACKEND / "tests" / "features").glob("*calliope*.feature"))

    untagged = [
        path.name
        for path in features
        if not re.search(r"^@calliope\nFeature:", path.read_text(encoding="utf-8"), re.MULTILINE)
    ]

    assert features
    assert untagged == []
