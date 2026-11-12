from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS

_SCRIPT = BACKEND / "ci_scripts" / "measure_network_listing.py"
_EVERY_TIME = {
    "start",
    "newest_networks",
    "last_network_page",
    "projects",
    "one_project",
    "project_networks",
    "create_network",
    "rename_network",
}
_EVERY_COUNT = {"files", "loose_objects"}


def _run_script(*arguments: str | Path) -> str:
    completed = subprocess.run(
        [sys.executable, str(_SCRIPT), *map(str, arguments)],
        capture_output=True,
        text=True,
        check=True,
        timeout=TIMEOUT_SECONDS,
    )
    return completed.stdout


def test_time_runs_twice_on_one_root_with_more_repeats_than_networks(tmp_path: Path) -> None:
    # Arrange
    root, filled, first, second = (tmp_path / name for name in ("root", "f", "1", "2"))
    _run_script("seed", "--backend", BACKEND, "--root", root, "--out", filled, "--networks", "1")

    # Act
    for out in (first, second):
        _run_script("time", "--backend", BACKEND, "--root", root, "--out", out, "--repeats", "3")

    # Assert
    assert set(json.loads(filled.read_text(encoding="utf-8"))) == {"fill_save"}
    results = json.loads(second.read_text(encoding="utf-8"))
    assert set(results) == _EVERY_TIME | _EVERY_COUNT
    assert all(results[name] > 0 for name in _EVERY_TIME)
    assert 0 < results["loose_objects"] < results["files"]


def test_the_report_divides_the_second_column_by_the_first(tmp_path: Path) -> None:
    # Arrange
    main, branch = tmp_path / "main.json", tmp_path / "branch.json"
    main.write_text(json.dumps({"projects": 0.5, "fill_save": 0.1, "files": 1500}), "utf-8")
    branch.write_text(json.dumps({"projects": 0.125, "files": 1000}), "utf-8")

    # Act
    report = _run_script("report", "--heading", "Windows", f"main={main}", f"branch={branch}")

    # Assert
    assert "| `GET /projects`, newest first (ms) | 500.0 | 125.0 | 0.25 |" in report
    assert "| Save a new network, while the root fills (ms) | 100.0 | n/a | n/a |" in report
    assert "| Files in the root | 1,500 | 1,000 | 0.67 |" in report
