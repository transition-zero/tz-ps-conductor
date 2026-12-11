import re
import shlex
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import PurePosixPath
from typing import Any

import yaml
from tz_ps_testing.paths import BACKEND, REPOSITORY

_SUITE = "tests/test_python_versions.py"
_WORKFLOWS = REPOSITORY / ".github" / "workflows"
_BACKEND_TESTS = _WORKFLOWS / "backend-tests.yml"
_CALLS_BACKEND_TESTS = "./.github/workflows/backend-tests.yml"
_CALLS_READS_THE_LAST_RELEASE_DATA = "./.github/workflows/backend-reads-the-last-release-data.yml"
_CALLS_THE_RELEASE_REFERENCE = "./.github/workflows/formula-query-release-reference.yml"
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


def test_only_the_nightly_and_a_release_run_the_memory_tests() -> None:
    # Act
    memory = _load_jobs("backend-tests.yml")["memory"]

    # Assert
    assert memory["if"] == "inputs.memory"
    assert _list_inputs("backend.yml", "memory") == [False, False, False]
    assert _list_inputs("nightly-release.yml", "memory") == [True, True, True]
    assert _list_inputs("release.yml", "memory") == [True, True, True]


def test_only_the_nightly_and_a_release_read_a_root_the_last_release_filled() -> None:
    """The job installs the last release's wheel, which costs minutes, so no pull request
    runs it, only the nightly and a release do (owner, 2026-12-03 and 2026-12-08). It has a
    workflow of its own, so no caller can turn it on by accident."""
    # Act
    callers = _find_the_callers(_CALLS_READS_THE_LAST_RELEASE_DATA)

    # Assert
    assert list(_load_jobs("backend-reads-the-last-release-data.yml")) == [
        "reads-the-last-release-data"
    ]
    assert callers == [
        ("nightly-release.yml", "reads-the-last-release-data"),
        ("release.yml", "reads-the-last-release-data"),
    ]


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


def test_the_nightly_tracking_issue_reports_every_leg_it_waits_on() -> None:
    """A leg in `needs` that reaches no `--leg` lets the issue comment that every platform
    passed, and close itself, on a night that leg failed."""
    # Arrange
    job = _load_jobs("nightly-release.yml")["tracking-issue"]
    (step,) = [held for held in job["steps"] if "nightly_tests_issue.py" in held.get("run", "")]

    # Act
    read = yaml.safe_dump(step)

    # Assert
    for need in job["needs"]:
        if need == "plan":
            continue
        assert f"needs.{need}." in read, need
    for name, value in step["env"].items():
        if "needs." in str(value):
            # The boundary matters: `$LEG` is a prefix of `$LEG_NAME`, so a plain `in`
            # reads the name of a leg as the result of that leg.
            assert re.search(rf"\${name}\b", step["run"]), name


def test_the_nightly_release_does_not_wait_on_measuring_the_release_tag() -> None:
    """Measuring a tag takes the one self-hosted Mac for up to five hours and says nothing
    about tonight's code, so no job may wait on it."""
    # Act
    jobs = _load_jobs("nightly-release.yml")

    # Assert
    assert _find_the_callers(_CALLS_THE_RELEASE_REFERENCE) == [
        ("nightly-release.yml", "formula-query-release-reference")
    ]
    waiting = [
        name
        for name, job in jobs.items()
        if "formula-query-release-reference" in job.get("needs", [])
    ]
    assert waiting == []
    # It takes the one self-hosted Mac, so it must queue behind the two legs that need
    # that runner rather than in front of them.
    assert "desktop" in jobs["formula-query-release-reference"]["needs"]
    assert "formula-query-benchmark" in jobs["formula-query-release-reference"]["needs"]


def test_the_release_gate_reads_the_verdict_the_benchmark_writes() -> None:
    """The verdict crosses two workflow files under one name, and a gate that reads a name
    nothing writes passes every night."""
    # Arrange
    benchmark = _load_workflow("formula-query-benchmark.yml")
    written = [
        step["with"]["name"]
        for step in benchmark["jobs"]["benchmark"]["steps"]
        if str(step.get("uses", "")).startswith("actions/upload-artifact")
    ]

    # Act
    (read,) = [
        step["with"]["name"]
        for step in _load_jobs("nightly-release.yml")["formula-query-regression"]["steps"]
        if str(step.get("uses", "")).startswith("actions/download-artifact")
    ]

    # Assert
    assert read == benchmark["env"]["VERDICT_ARTIFACT"]
    assert "${{ env.VERDICT_ARTIFACT }}" in written


def test_each_attempt_of_the_benchmark_writes_a_verdict_of_its_own() -> None:
    """A re-run keeps the earlier attempt's artifacts. Under one name for every attempt, an
    attempt that loses its runner before it uploads leaves the earlier attempt's verdict for
    the gate, which then stops a release on a night that measured nothing."""
    # Act
    held = _load_workflow("formula-query-benchmark.yml")

    # Assert
    assert "github.run_attempt" in held["env"]["VERDICT_ARTIFACT"]


def test_only_a_real_nightly_replaces_the_timing_history() -> None:
    """Every run of the benchmark uploads the history under one name, and the next night
    reads the newest of that name. A run started by hand, or a dry run, would take a slot of
    the thirty the release gate reads its medians over."""
    # Arrange
    held = _load_workflow("formula-query-benchmark.yml")
    steps = held["jobs"]["benchmark"]["steps"]
    dispatch = held[True]["workflow_dispatch"] or {}

    # Act
    uploads = [
        step
        for step in steps
        if step.get("with", {}).get("name") == "${{ env.HISTORY_ARTIFACT }}"
        and str(step.get("uses", "")).startswith("actions/upload-artifact")
    ]

    # Assert
    assert uploads, _list_benchmark_step_names()
    for step in uploads:
        assert "inputs.write_history" in str(step["if"]), step["name"]
    assert "write_history" not in (dispatch.get("inputs") or {})
    asked = _load_jobs("nightly-release.yml")["formula-query-benchmark"]["with"]["write_history"]
    assert "inputs.dry_run" in asked and "refs/heads/main" in asked, asked


def test_the_release_leg_measures_a_tag_again_when_its_subject_changed() -> None:
    """The comparison reads a timing of another machine, or over another network, as no
    reference. The leg measures a tag once, so either change would leave the release
    comparison with no reference of any kind until the next release tag."""
    # Arrange
    steps = _load_jobs("formula-query-release-reference.yml")["measure-the-release-tag"]["steps"]
    asked = _load_jobs("nightly-release.yml")["formula-query-release-reference"]["with"]

    # Act
    (decide,) = [step for step in steps if step.get("id") == "decide"]

    # Assert
    assert asked["runner"] == "${{ needs.formula-query-benchmark.outputs.runner }}"
    assert asked["shape"] == "${{ needs.formula-query-benchmark.outputs.shape }}"
    assert decide["env"]["MACHINE"] == "${{ inputs.runner }}"
    assert decide["env"]["NETWORK"] == "${{ inputs.shape }}"
    assert ".runner" in decide["run"] and ".shape" in decide["run"]


def test_the_formula_query_benchmark_has_no_schedule_of_its_own() -> None:
    """The nightly release calls it. A schedule as well would take the self-hosted Mac
    twice a night and halve how far back the thirty-entry history reaches."""
    # Act
    held = _load_workflow("formula-query-benchmark.yml")

    # Assert
    assert "schedule" not in held[True], held[True]
    assert "workflow_call" in held[True]


def _list_benchmark_step_names() -> list[str]:
    return [
        str(step.get("name", step.get("uses", "")))
        for step in _load_workflow("formula-query-benchmark.yml")["jobs"]["benchmark"]["steps"]
    ]


def _get_benchmark_step(holds: str) -> int:
    """Where one step of the benchmark job sits, by a phrase of its own run or name."""
    steps = _load_workflow("formula-query-benchmark.yml")["jobs"]["benchmark"]["steps"]
    found = [
        at
        for at, step in enumerate(steps)
        if holds in str(step.get("run", "")) or holds in str(step.get("name", ""))
    ]
    assert len(found) == 1, f"{len(found)} steps hold {holds}: {_list_benchmark_step_names()}"
    return found[0]


def test_the_benchmark_writes_a_verdict_before_it_can_fail() -> None:
    """A re-run keeps the earlier attempt's artifacts, so an attempt that fails before the
    comparison must still upload a verdict of its own. The gate reads the artifact, not the
    job's outcome, and would otherwise read the earlier attempt's verdict as tonight's."""
    # Arrange
    steps = _load_workflow("formula-query-benchmark.yml")["jobs"]["benchmark"]["steps"]
    (uploaded,) = [
        str(step["with"]["path"])
        for step in steps
        if step.get("with", {}).get("name") == "${{ env.VERDICT_ARTIFACT }}"
    ]

    # Act
    written = _get_benchmark_step("Hold a verdict")

    # Assert
    assert written < _get_benchmark_step("build_benchmark_root.sh")
    assert PurePosixPath(uploaded).name in str(steps[written]["run"])


def test_the_benchmark_holds_the_timing_window_before_it_measures() -> None:
    """The window reaches the next night only as an artifact this run uploads again. A copy
    taken after the measurement is never made on a night that cannot measure, and the
    window then expires 90 days after the last night that could."""
    # Act
    held = _get_benchmark_step("Hold the window")

    # Assert
    assert held < _get_benchmark_step("build_benchmark_root.sh")
    assert held < _get_benchmark_step("measure_value_queries.py")


def test_the_benchmark_names_its_run_to_the_comparison() -> None:
    """Without the run id the comparison cannot tell a re-run's own earlier attempt from
    last night, and it would compare with the reading the re-run replaces."""
    # Act
    steps = _load_workflow("formula-query-benchmark.yml")["jobs"]["benchmark"]["steps"]

    # Assert
    (compare,) = [
        str(step["run"])
        for step in steps
        if "compare_value_query_timings.py" in str(step.get("run", ""))
    ]
    assert "--run-id" in compare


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
