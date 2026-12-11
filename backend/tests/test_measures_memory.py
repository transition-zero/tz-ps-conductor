"""The measures write runs in a child process of its own, after a warm-up write in that
process."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support.waits import wait_until

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "measures_memory_child.py"

_MEASURES_LIMIT_BYTES = 1024**3
"""At half this limit, one copy of a part runs out of its quarter on 12 cores."""

_TIMESTEP_COUNT = 10_000

_RUN_VALUE_ROWS_BY_REQUEST = {"every measure": 70_930_489, "supply": 12_981_298}
"""The rows each request writes for the child's version, which shows the request ran.
``supply`` alone is the request whose windows the largest single measure sizes, where every
measure at once leaves the most behind in each window."""


@pytest.mark.parametrize("asked", _RUN_VALUE_ROWS_BY_REQUEST)
def test_the_measures_write_of_a_version_too_large_for_one_window_stays_in_its_limit(
    asked: str, tmp_path: Path
) -> None:
    # Act
    measured = _run_measured_write(tmp_path, asked)

    # Assert
    assert measured["run_value_rows"] == _RUN_VALUE_ROWS_BY_REQUEST[asked]
    growth = measured["rss_peak"] - measured["rss_before"]
    assert growth <= _MEASURES_LIMIT_BYTES, (
        f"the measures write of {asked} grew the RSS by {growth} bytes, above its limit of "
        f"{_MEASURES_LIMIT_BYTES}, for {measured['run_value_rows']} run values"
    )


def _run_measured_write(root: Path, asked: str) -> dict[str, int]:
    measures = [] if asked == "every measure" else [asked]
    arguments = [str(root), str(_TIMESTEP_COUNT), str(_MEASURES_LIMIT_BYTES), *measures]
    output, errors = root / "child.out", root / "child.err"
    with output.open("w") as stdout, errors.open("w") as stderr:
        child = subprocess.Popen(
            [sys.executable, str(_CHILD), *arguments], stdout=stdout, stderr=stderr
        )
        try:
            wait_until(lambda: child.poll() is not None, "the measures write")
        finally:
            child.kill()
            child.wait()
    assert child.returncode == 0, errors.read_text()
    measured: dict[str, int] = json.loads(output.read_text().splitlines()[-1])
    return measured
