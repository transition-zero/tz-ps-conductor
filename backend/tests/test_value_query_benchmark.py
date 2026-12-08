"""The benchmark of #3136 over a fixture small enough for the pull request gate.

Both scripts run in a child process, because ``measure_value_queries.py`` installs an
OpenTelemetry tracer provider and the test process must never hold one (see
backend/CLAUDE.md's Tests convention).

What this proves is that the two scripts still work, not how fast anything is: the nightly
measures the elec-scale network, and a timing taken on this machine in this shape compares
with nothing.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from collections.abc import Sequence
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    ANSWER_SQL_SPAN,
    ENTRY_COUNT_ATTRIBUTE,
    GIT_EXTRACTION_SPAN,
    SERIES_VALIDATION_SPAN,
)
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPTS = BACKEND / "ci_scripts"

_SHAPE = ("--buses", "4", "--generators", "11", "--loads", "2", "--snapshots", "24")
"""Twenty-four snapshots, because the day-long chart case asks for a window of 24 and a
shorter axis refuses it."""

_COMPILED_CASE = "scalar-mean-availability"
"""A scalar whose formula states its own reduction, so the compiled aggregate answers it as
one number."""

_GROUPED_CASE = "chart-hourly-day"
"""A read that answers one figure for each timestep, which the grouped plan answers."""

_MEASURE_CASE = "measure-supply"
"""A read of a measure, which copies the version's run values out of the commit. It is the
one case here that copies anything out of git: the JSON mirror serves the series."""

_TAG = "v9.9.9"

_SILENT_NIGHTS = 20
"""How many nights that read no case the history gets, which must stay above the seven each
end of the window takes a median over (``compare_value_query_timings.COMPARISON_ENTRIES``)
and below the thirty one machine and network keeps."""


@pytest.fixture(scope="module")
def measured(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    work = tmp_path_factory.mktemp("value-query-benchmark")
    _run_script("build_elec_scale_fixture.py", ["--root", str(work / "root"), *_SHAPE])
    timings = work / "timings.json"
    _run_script(
        "measure_value_queries.py",
        [
            "--root",
            str(work / "root"),
            "--json",
            str(timings),
            "--repeats",
            "1",
            "--only",
            _COMPILED_CASE,
            _GROUPED_CASE,
            _MEASURE_CASE,
        ],
    )
    held: dict[str, Any] = json.loads(timings.read_text())
    return held


def _run_script(name: str, arguments: Sequence[str]) -> str:
    completed = _run_script_allowing_a_failure(name, arguments)
    assert completed.returncode == 0, f"{name} failed:\n{completed.stdout}\n{completed.stderr}"
    return completed.stdout


def _run_script_allowing_a_failure(
    name: str, arguments: Sequence[str]
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(_SCRIPTS / name), *arguments],
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        cwd=BACKEND,
    )


def _get_case(measured: dict[str, Any], case_id: str) -> dict[str, Any]:
    cases = measured["cases"]
    assert isinstance(cases, list)
    found: list[dict[str, Any]] = [case for case in cases if case["case_id"] == case_id]
    assert found, f"{case_id} is not in the measured cases"
    return found[0]


def _read_counts(report: str) -> dict[str, int]:
    """The counts line of the report, as a number for each verdict. A substring test
    against the report cannot fail: the line names every verdict whatever the outcome."""
    counts = {
        verdict: int(found.group(1))
        for verdict in (
            "fail",
            "warn",
            "no reference",
            "newly answered",
            "not answered",
            "not compared",
            "ok",
        )
        if (found := re.search(rf"{verdict}: (\d+)", report))
    }
    assert len(counts) == 7, f"the report holds no counts line:\n{report}"
    return counts


def _build_history_from(measured: dict[str, Any], tmp_path: Path) -> Path:
    current = tmp_path / "reference-timings.json"
    current.write_text(json.dumps(measured))
    history = tmp_path / "history.json"
    _run_script(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-history", str(history)],
    )
    return history


def test_the_benchmark_answers_every_case_it_was_given(measured: dict[str, Any]) -> None:
    # Arrange / Act in the fixture
    # Assert
    for case_id in (_COMPILED_CASE, _GROUPED_CASE):
        case = _get_case(measured, case_id)
        assert case["first"]["outcome"] == "answered"
        assert case["first"]["seconds"] > 0.0


def test_the_benchmark_times_the_run_values_a_measure_read_copies_out(
    measured: dict[str, Any],
) -> None:
    """The copy is one blob rather than the many a series takes, and it was outside the
    span, so the phase said a measure read copied nothing out of git."""
    # Arrange / Act in the fixture
    # Assert
    phases = _get_case(measured, _MEASURE_CASE)["first"]["phases"]
    extractions = [phase for phase in phases if phase["span"] == GIT_EXTRACTION_SPAN]
    assert extractions, phases
    assert sum(phase["attributes"][ENTRY_COUNT_ATTRIBUTE] for phase in extractions) >= 1, phases


def test_the_benchmark_reads_the_phase_spans_the_read_opened(measured: dict[str, Any]) -> None:
    """A read the JSON mirror serves copies no blob out of the commit, so it opens two of
    the three spans. The third stands for a read of a version the mirror does not hold."""
    # Arrange / Act in the fixture
    # Assert
    spans = {phase["span"] for phase in _get_case(measured, _COMPILED_CASE)["first"]["phases"]}
    assert spans == {SERIES_VALIDATION_SPAN, ANSWER_SQL_SPAN}


def test_the_run_records_the_machine_and_the_settings(measured: dict[str, Any]) -> None:
    # Arrange / Act in the fixture
    # Assert
    assert measured["settings"]["backend"] == "GIT"
    assert measured["settings"]["duckdb_memory_limit_bytes"] > 0
    assert measured["runner"]["machine"]
    assert measured["storage"]["parquet_files"] > 0


def test_a_comparison_with_no_reference_warns_and_does_not_fail(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))

    # Act
    report = _run_script(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-history", str(tmp_path / "history.json")],
    )

    # Assert
    counts = _read_counts(report)
    assert counts["fail"] == 0
    assert counts["no reference"] > 0


@pytest.mark.parametrize(
    ("ratio", "exit_code", "verdict", "absent"),
    [
        (11.0, 1, "fail", None),
        (9.0, 0, "warn", "fail"),
        (2.5, 0, "warn", "fail"),
        (1.5, 0, "ok", "warn"),
    ],
)
def test_a_comparison_reads_each_verdict_on_the_side_of_the_threshold_it_belongs_to(
    measured: dict[str, Any],
    tmp_path: Path,
    ratio: float,
    exit_code: int,
    verdict: str,
    absent: str | None,
) -> None:
    """Each threshold from both sides. 9 and 11 hold the fail threshold between them, and
    1.5 and 2.5 hold the warn threshold, so moving either one by a step fails a case here.
    """
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    history.write_text(json.dumps(_build_faster_history(json.loads(history.read_text()), ratio)))

    held = tmp_path / "verdict.txt"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history), "--write-verdict", str(held)],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert completed.returncode == exit_code, completed.stdout
    assert counts[verdict] > 0
    assert held.read_text().strip() == ("yes" if verdict == "fail" else "no")
    if absent is not None:
        assert counts[absent] == 0, completed.stdout


def test_a_reading_that_starts_to_refuse_fails_the_leg_and_stops_no_release(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A refusal is not a measured ratio, so it is not the tenfold regression the owner
    rules a release back for. It still fails the leg, which the night reports."""
    # Arrange
    history = _build_history_from(measured, tmp_path)
    refused = deepcopy(measured)
    case = _get_case(refused, _COMPILED_CASE)
    case["first"]["outcome"] = "QueryTooLargeError"
    for reading in case["repeats"]:
        reading["outcome"] = "QueryTooLargeError"
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))
    held = tmp_path / "verdict.txt"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history), "--write-verdict", str(held)],
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert _read_counts(completed.stdout)["fail"] > 0
    assert held.read_text().strip() == "no"


@pytest.mark.parametrize("refused_readings", [("first", "repeat"), ("repeat",)])
def test_a_comparison_fails_a_reading_the_reference_timed_and_this_run_refused(
    measured: dict[str, Any], tmp_path: Path, refused_readings: tuple[str, ...]
) -> None:
    """The second case is the one a per-case refusal missed: the first read still answers,
    so the case carries a time, and only its repeat reads stopped being answered."""
    # Arrange
    history = _build_history_from(measured, tmp_path)
    refused = deepcopy(measured)
    case = _get_case(refused, _COMPILED_CASE)
    if "first" in refused_readings:
        case["first"]["outcome"] = "QueryTooLargeError"
    for reading in case["repeats"]:
        reading["outcome"] = "QueryTooLargeError"
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert _read_counts(completed.stdout)["fail"] > 0
    assert _COMPILED_CASE in completed.stdout


def test_a_comparison_fails_a_run_that_answered_no_case(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    # Arrange
    refused = deepcopy(measured)
    for case in refused["cases"]:
        case["first"]["outcome"] = "QueryTooLargeError"
        case["repeats"] = []
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py", ["--current", str(current)]
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert "no case of this run was answered" in completed.stdout


def test_a_run_that_proves_nothing_fails_the_leg_and_stops_no_release(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """The exit code fails the benchmark leg, and the verdict is what a caller stops a
    release on. A run that measured nothing is not a tenfold regression, so the night
    releases and the leg is reported."""
    # Arrange
    refused = deepcopy(measured)
    for case in refused["cases"]:
        case["first"]["outcome"] = "QueryTooLargeError"
        case["repeats"] = []
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))
    held = tmp_path / "verdict.txt"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-verdict", str(held)],
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert held.read_text().strip() == "no"


def test_a_reading_the_reference_refused_and_this_run_answered_is_reported_as_newly_answered(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A read that became possible has no earlier time to be slower than, so it fails
    nothing. It must still be told apart from a reading no reference ever timed."""
    # Arrange
    refused = deepcopy(measured)
    case = _get_case(refused, _GROUPED_CASE)
    case["first"]["outcome"] = "QueryTooLargeError"
    for reading in case["repeats"]:
        reading["outcome"] = "QueryTooLargeError"
    reference = tmp_path / "reference-timings.json"
    reference.write_text(json.dumps(refused))
    history = tmp_path / "history.json"
    _run_script(
        "compare_value_query_timings.py",
        ["--current", str(reference), "--write-history", str(history)],
    )
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert completed.returncode == 0, completed.stdout
    assert counts["newly answered"] > 0, completed.stdout
    assert counts["fail"] == 0


def test_a_release_refusal_from_another_network_says_nothing_about_this_run(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """The network decides whether a read is refused at all, because the cell limit counts
    the cells of the network. A refusal taken over another network would otherwise read as a
    read that became possible tonight."""
    # Arrange
    refused = deepcopy(measured)
    case = _get_case(refused, _GROUPED_CASE)
    case["first"]["outcome"] = "QueryTooLargeError"
    for reading in case["repeats"]:
        reading["outcome"] = "QueryTooLargeError"
    tag_timings = tmp_path / "tag-timings.json"
    tag_timings.write_text(json.dumps(refused))
    release = tmp_path / "release.json"
    _run_script(
        "compare_value_query_timings.py",
        ["--current", str(tag_timings), "--write-release", str(release), "--tag", "v9.9.9"],
    )
    held = json.loads(release.read_text())
    held["shape"] = "snapshots=8760/Generator=26803"
    release.write_text(json.dumps(held))
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--release", str(release)],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert counts["newly answered"] == 0, completed.stdout
    assert counts["fail"] == 0, completed.stdout


def test_a_release_reference_is_written_with_its_tag_and_read_back(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    release = tmp_path / "release.json"
    without_release = _run_script(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-release", str(release), "--tag", _TAG],
    )

    # Act
    with_release = _run_script(
        "compare_value_query_timings.py", ["--current", str(current), "--release", str(release)]
    )

    # Assert
    assert json.loads(release.read_text())["tag"] == _TAG
    assert f"release {_TAG}" in with_release, with_release
    assert (
        _read_counts(with_release)["no reference"] < _read_counts(without_release)["no reference"]
    )
    assert _read_counts(with_release)["fail"] == 0


def test_a_comparison_does_not_fail_a_case_this_run_no_longer_holds(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A case renamed or removed from the catalogue stays in the history for up to thirty
    nights. Failing on it would fail every one of those nights."""
    # Arrange
    history = _build_history_from(measured, tmp_path)
    retired = deepcopy(measured)
    retired["cases"] = [case for case in retired["cases"] if case["case_id"] != _COMPILED_CASE]
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(retired))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    assert completed.returncode == 0, completed.stdout
    assert _read_counts(completed.stdout)["not compared"] > 0


def test_a_run_that_answered_nothing_writes_no_release_reference(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A reference holding no timing would make the nightly take the tag as measured and
    never measure it again."""
    # Arrange
    refused = deepcopy(measured)
    for case in refused["cases"]:
        case["first"]["outcome"] = "QueryTooLargeError"
        case["repeats"] = []
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))
    release = tmp_path / "release.json"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-release", str(release), "--tag", _TAG],
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert not release.exists()


def test_a_night_that_answered_nothing_leaves_the_history_as_it_was(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """Such a night holds no timing, so joining the history would take a slot of the window
    the medians read, and thirty of them would evict every timed entry of that machine and
    network."""
    # Arrange
    refused = deepcopy(measured)
    for case in refused["cases"]:
        case["first"]["outcome"] = "QueryTooLargeError"
        case["repeats"] = []
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))
    history = _build_history_from(measured, tmp_path)
    held = json.loads(history.read_text())
    written = tmp_path / "next-history.json"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        [
            "--current",
            str(current),
            "--history",
            str(history),
            "--write-history",
            str(written),
        ],
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert json.loads(written.read_text()) == held


def test_a_night_that_read_no_case_of_its_own_keeps_its_timings_on_a_rerun(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A re-run replaces its own earlier attempt. Where the re-run answers nothing, the
    timings that attempt wrote are the only ones the night has, so they stay."""
    # Arrange
    refused = deepcopy(measured)
    for case in refused["cases"]:
        case["first"]["outcome"] = "QueryTooLargeError"
        case["repeats"] = []
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(refused))
    history = _build_history_from(measured, tmp_path)
    attempt = json.loads(history.read_text())
    for entry in attempt["entries"]:
        entry["run_id"] = "99"
    history.write_text(json.dumps(attempt))
    written = tmp_path / "next-history.json"

    # Act
    _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        [
            "--current",
            str(current),
            "--run-id",
            "99",
            "--history",
            str(history),
            "--write-history",
            str(written),
        ],
    )

    # Assert
    assert json.loads(written.read_text()) == attempt


def test_a_night_that_did_not_read_a_case_takes_no_slot_of_that_case_window(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """The week reads the newest seven entries. Seven that never read this case would leave
    it with no reference while the timings it needs sit one place further back."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    held = json.loads(history.read_text())
    timed = _build_faster_entry(held["entries"][0], 1.0)
    silent = deepcopy(timed)
    silent["seconds"] = {}
    silent["refused"] = {}
    held["entries"] = [timed, *[deepcopy(silent) for _ in range(_SILENT_NIGHTS)]]
    history.write_text(json.dumps(held))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    assert _read_reference_seconds(completed.stdout, _COMPILED_CASE, "last week") != "-", (
        completed.stdout
    )


def test_a_case_refused_all_week_keeps_the_timing_of_the_month_behind_it(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A case refused for a week while the others answered holds the week window, so the
    week has no timing for it. The reading it was last timed by is still compared, under
    the month, which is the label that is true of it."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    held = json.loads(history.read_text())
    timed = _build_faster_entry(held["entries"][0], 1.0)
    refusing = _build_entry_refusing(timed, _COMPILED_CASE)
    held["entries"] = [timed, *[deepcopy(refusing) for _ in range(_SILENT_NIGHTS)]]
    history.write_text(json.dumps(held))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    assert _read_reference_seconds(completed.stdout, _COMPILED_CASE, "last week") == "-"
    assert _read_reference_seconds(completed.stdout, _COMPILED_CASE, "last month") != "-", (
        completed.stdout
    )


def test_a_fixture_that_writes_other_numbers_over_the_same_counts_is_another_subject(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """The counts alone would let another seed, or another carrier storing a series, compare
    against history taken on numbers it no longer reads."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    held = _build_faster_history(json.loads(history.read_text()), 10.0)
    for entry in held["entries"]:
        entry["shape"] = re.sub(r"fixture=\w+", "fixture=0123456789abcdef", entry["shape"])
    history.write_text(json.dumps(held))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert counts["fail"] == 0, completed.stdout
    assert counts["no reference"] > 0, completed.stdout


def test_a_rerun_replaces_its_own_entry_and_does_not_compare_with_it(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """The history a re-run reads is the one its own earlier attempt uploaded, and that
    attempt holds the reading the re-run exists to replace. Comparing with it would clear a
    tenfold regression, because the earlier reading would raise the median it is measured
    against."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    attempt = json.loads(history.read_text())
    for entry in attempt["entries"]:
        entry["run_id"] = "99"
    attempt["entries"] = [_build_faster_entry(entry, 10.0) for entry in attempt["entries"]]
    history.write_text(json.dumps(attempt))
    written = tmp_path / "next-history.json"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        [
            "--current",
            str(current),
            "--run-id",
            "99",
            "--history",
            str(history),
            "--write-history",
            str(written),
        ],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert counts["no reference"] > 0, completed.stdout
    assert counts["ok"] == 0, completed.stdout
    assert [entry["run_id"] for entry in json.loads(written.read_text())["entries"]] == ["99"]


def test_a_case_whose_formula_changed_is_not_compared_with_the_formula_it_replaced(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A case id is the name of a workload, not of a timing. An edited formula that reads
    ten times as much is not a regression, and must not stop a release."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    held = json.loads(history.read_text())
    held["entries"] = [_build_faster_entry(entry, 10.0) for entry in held["entries"]]
    for entry in held["entries"]:
        entry["expressions"] = {case_id: "sum(Generator.p_nom)" for case_id in entry["seconds"]}
    history.write_text(json.dumps(held))
    verdict = tmp_path / "verdict.txt"

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        [
            "--current",
            str(current),
            "--history",
            str(history),
            "--write-verdict",
            str(verdict),
        ],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert completed.returncode == 0, completed.stdout
    assert counts["fail"] == 0, completed.stdout
    assert verdict.read_text().strip() == "no"


def test_a_reference_measured_over_another_network_is_no_reference(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    """A fixture given more components or a longer time axis reads more, so a timing taken
    over it answers another question. Compared across a shape change, the new shape would
    read as a regression and could stop a release."""
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = _build_history_from(measured, tmp_path)
    held = _build_faster_history(json.loads(history.read_text()), 10.0)
    for entry in held["entries"]:
        entry["shape"] = "snapshots=8760/Generator=26803"
    history.write_text(json.dumps(held))

    # Act
    completed = _run_script_allowing_a_failure(
        "compare_value_query_timings.py",
        ["--current", str(current), "--history", str(history)],
    )

    # Assert
    counts = _read_counts(completed.stdout)
    assert counts["fail"] == 0, completed.stdout
    assert counts["no reference"] > 0, completed.stdout


def test_the_benchmark_refuses_a_case_id_no_case_carries(tmp_path: Path) -> None:
    """A misspelt id measured nothing and exited 0, so the run looked like a benchmark
    that answered no case. The root is never read: the refusal comes first."""
    # Arrange / Act
    completed = _run_script_allowing_a_failure(
        "measure_value_queries.py",
        ["--root", str(tmp_path / "unread"), "--only", "scalar-mean-avilability"],
    )

    # Assert
    assert completed.returncode == 2, completed.stdout
    assert "scalar-mean-avilability" in completed.stderr


def _build_entry_refusing(entry: dict[str, Any], case_id: str) -> dict[str, Any]:
    """One entry of the history that read every case and was refused this one."""
    held = deepcopy(entry)
    readings = held["seconds"].pop(case_id)
    held["refused"] = {case_id: sorted(readings)}
    return held


def _read_reference_seconds(report: str, case_id: str, reference: str) -> str:
    """The reference time the report shows for the first read of one case, as the cell holds
    it: ``-`` where that reference timed nothing."""
    pattern = rf"\| {re.escape(case_id)} \| first \| {re.escape(reference)} \| ([^|]+) \|"
    found = re.search(pattern, report)
    assert found, f"the report holds no {reference} row for {case_id}:\n{report}"
    return found.group(1).strip()


def _build_faster_entry(entry: dict[str, Any], ratio: float) -> dict[str, Any]:
    """One entry of the history whose every reading is ``ratio`` times faster than this
    run's, so a comparison that reads it answers that ratio."""
    held = deepcopy(entry)
    for case in held["seconds"].values():
        for reading, seconds in case.items():
            case[reading] = seconds / ratio
    return held


def _build_faster_history(held: dict[str, Any], ratio: float) -> dict[str, Any]:
    held["entries"] = [_build_faster_entry(entry, ratio) for entry in held["entries"]]
    return held
