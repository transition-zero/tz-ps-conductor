"""The measures write runs in a child process of its own, after a warm-up write in that
process."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "measures_memory_child.py"

_CHILD_SECONDS = 600

_MEASURES_LIMIT_BYTES = 1024**3
"""At half this limit, one copy of a part runs out of its quarter on 12 cores."""

_TIMESTEP_COUNT = 10_000

_RUN_VALUE_ROWS = 70_930_489
"""On one Apple Silicon Mac the write grew the RSS by 787 MB and 789 MB, and by 1.83 GB in
one window."""


def test_the_measures_write_of_a_version_too_large_for_one_window_stays_in_its_limit(
    tmp_path: Path,
) -> None:
    # Act
    measured = _run_measured_write(tmp_path)

    # Assert
    assert measured["run_value_rows"] == _RUN_VALUE_ROWS
    growth = measured["rss_peak"] - measured["rss_before"]
    assert growth <= _MEASURES_LIMIT_BYTES, (
        f"the measures write grew the RSS by {growth} bytes, above its limit of "
        f"{_MEASURES_LIMIT_BYTES}, for {measured['run_value_rows']} run values"
    )


def _run_measured_write(root: Path) -> dict[str, int]:
    finished = subprocess.run(
        [sys.executable, str(_CHILD), str(root), str(_TIMESTEP_COUNT), str(_MEASURES_LIMIT_BYTES)],
        capture_output=True,
        text=True,
        check=False,
        timeout=_CHILD_SECONDS,
    )
    assert finished.returncode == 0, finished.stderr
    measured: dict[str, int] = json.loads(finished.stdout.splitlines()[-1])
    return measured
