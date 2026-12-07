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
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import ANSWER_SQL_SPAN, GIT_EXTRACTION_SPAN, SERIES_VALIDATION_SPAN
from tz_ps_testing.paths import BACKEND

_SCRIPTS = BACKEND / "ci_scripts"

_BUILD_SECONDS = 600

_MEASURE_SECONDS = 600

_SHAPE = ("--buses", "4", "--generators", "11", "--loads", "2", "--snapshots", "24")
"""Twenty-four snapshots, because the day-long chart case asks for a window of 24 and a
shorter axis refuses it."""

_COMPILED_CASE = "chart-scalar-mean-year"
"""A scalar whose formula states its own reduction, so the compiled aggregate answers it
and the three phase spans are opened. An engine case opens none."""

_ENGINE_CASE = "chart-hourly-day"


@pytest.fixture(scope="module")
def measured(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Any]:
    work = tmp_path_factory.mktemp("value-query-benchmark")
    _run_script(
        "build_elec_scale_fixture.py", ["--root", str(work / "root"), *_SHAPE], _BUILD_SECONDS
    )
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
            _ENGINE_CASE,
        ],
        _MEASURE_SECONDS,
    )
    held: dict[str, Any] = json.loads(timings.read_text())
    return held


def _run_script(name: str, arguments: Sequence[str], seconds: int) -> str:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPTS / name), *arguments],
        capture_output=True,
        text=True,
        timeout=seconds,
        cwd=BACKEND,
    )
    assert completed.returncode == 0, f"{name} failed:\n{completed.stdout}\n{completed.stderr}"
    return completed.stdout


def _find_case(measured: dict[str, Any], case_id: str) -> dict[str, Any]:
    cases = measured["cases"]
    assert isinstance(cases, list)
    found: list[dict[str, Any]] = [case for case in cases if case["case_id"] == case_id]
    assert found, f"{case_id} is not in the measured cases"
    return found[0]


def test_the_benchmark_answers_every_case_it_was_given(measured: dict[str, Any]) -> None:
    # Arrange / Act in the fixture
    # Assert
    for case_id in (_COMPILED_CASE, _ENGINE_CASE):
        case = _find_case(measured, case_id)
        assert case["first"]["outcome"] == "answered"
        assert case["first"]["seconds"] > 0.0


def test_the_benchmark_reads_the_three_phase_spans(measured: dict[str, Any]) -> None:
    # Arrange / Act in the fixture
    # Assert
    spans = {phase["span"] for phase in _find_case(measured, _COMPILED_CASE)["first"]["phases"]}
    assert spans == {GIT_EXTRACTION_SPAN, SERIES_VALIDATION_SPAN, ANSWER_SQL_SPAN}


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
        60,
    )

    # Assert
    assert "fail: 0" in report
    assert "no reference" in report


def test_a_comparison_fails_a_timing_ten_times_the_reference(
    measured: dict[str, Any], tmp_path: Path
) -> None:
    # Arrange
    current = tmp_path / "timings.json"
    current.write_text(json.dumps(measured))
    history = tmp_path / "history.json"
    _run_script(
        "compare_value_query_timings.py",
        ["--current", str(current), "--write-history", str(history)],
        60,
    )
    history.write_text(json.dumps(_build_faster_history(json.loads(history.read_text()))))

    # Act
    completed = subprocess.run(
        [
            sys.executable,
            str(_SCRIPTS / "compare_value_query_timings.py"),
            "--current",
            str(current),
            "--history",
            str(history),
        ],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=BACKEND,
    )

    # Assert
    assert completed.returncode == 1, completed.stdout
    assert "fail" in completed.stdout


def _build_faster_history(held: dict[str, Any]) -> dict[str, Any]:
    """Every reference a twentieth of what was measured, so each ratio is 20."""
    for entry in held["entries"]:
        for case in entry["seconds"].values():
            for reading, seconds in case.items():
                case[reading] = seconds / 20
    return held
