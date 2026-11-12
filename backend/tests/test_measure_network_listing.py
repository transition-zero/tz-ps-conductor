from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPT = BACKEND / "ci_scripts" / "measure_network_listing.py"
_EVERY_OPERATION = {
    "save",
    "start",
    "newest_networks",
    "last_network_page",
    "projects",
    "one_project",
    "project_networks",
    "rename_network",
}


def _run_script(*arguments: str | Path) -> str:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), *map(str, arguments)],
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )
    return completed.stdout


def test_seed_and_time_record_every_operation_with_more_repeats_than_networks(
    tmp_path: Path,
) -> None:
    # Arrange
    root, out = tmp_path / "root", tmp_path / "results.json"
    storage = ("--backend", BACKEND, "--root", root, "--out", out)

    # Act
    _run_script("seed", *storage, "--projects", "1", "--networks", "1")
    _run_script("time", *storage, "--repeats", "3")

    # Assert
    results = json.loads(out.read_text(encoding="utf-8"))
    assert set(results) == _EVERY_OPERATION
    assert all(seconds > 0 for seconds in results.values())


def test_the_report_divides_the_second_column_by_the_first(tmp_path: Path) -> None:
    # Arrange
    base, head = tmp_path / "base.json", tmp_path / "head.json"
    base.write_text(json.dumps({"projects": 0.5, "save": 0.1}), encoding="utf-8")
    head.write_text(json.dumps({"projects": 0.125}), encoding="utf-8")

    # Act
    report = _run_script("report", "--heading", "Windows", f"base={base}", f"head={head}")

    # Assert
    assert "| `GET /projects`, newest first | 500.0 | 125.0 | 0.25 |" in report
    assert "| Save a new network (while the root fills) | 100.0 | n/a | n/a |" in report
