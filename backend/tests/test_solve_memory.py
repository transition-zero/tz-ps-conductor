"""A year of hourly values crosses the object store without becoming Python objects.

``tracemalloc`` counts allocations through Python's own allocator and not the buffer of a
NumPy array, so it measures exactly the thing this work removes: one Python object for
each number.

Each solve runs in a child process of its own. In a long-lived worker, a path resolved
during the solve can grow CPython's table of interned strings, one block the size of every
string the earlier tests interned; on 3.13 that block was 15 MB.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from tz_ps_models import JobStatus

from tests.support.solve_memory_child import GENERATORS, SNAPSHOTS
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import ENV_VAR

pytestmark = [pytest.mark.slow, pytest.mark.memory]

_CHILD = Path(__file__).parent / "support" / "solve_memory_child.py"

_VALUE_COUNT = SNAPSHOTS * GENERATORS
"""The input series carry this many numbers, and the solved series as many again."""

_BYTES_PER_PYTHON_FLOAT = 32
"""24 for the float object and 8 for the reference to it."""

_A_PYTHON_OBJECT_PER_NUMBER = _VALUE_COUNT * _BYTES_PER_PYTHON_FLOAT
"""5.6 MB, which is what one pass of the input numbers through Python costs. The old
path made two, because the solved numbers came back the same way."""

_BOUND = 3_000_000
"""Measured at 2.0 MB from a stored version and 1.1 to 1.5 MB from a handover, on Linux
with 3.13 and 3.14 and on macOS with 3.13. It does not grow with the network: what it holds
is the document and the run's own bookkeeping. Read it against the figure above, which is why
the number is fixed rather than a fraction of the values.

Raise it only with a new measurement beside it. A bound that grows with the network is
the failure this test exists to catch."""


def _measure_solve(root: Path, case: str) -> dict[str, object]:
    config = json.dumps({"storage": {"root_path": str(root / "warehouse")}})
    finished = subprocess.run(
        [sys.executable, str(_CHILD), str(root / "objects"), case],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
        env={**os.environ, ENV_VAR: config},
    )
    assert finished.returncode == 0, finished.stderr
    measured: dict[str, object] = json.loads(finished.stdout.splitlines()[-1])
    return measured


@pytest.mark.parametrize(
    "case",
    ["stored", "handover"],
    ids=["from-a-stored-version", "from-a-handover-into-a-handover"],
)
def test_a_year_of_hourly_values_is_solved_within_the_bound(tmp_path: Path, case: str) -> None:
    # Act
    measured = _measure_solve(tmp_path, case)

    # Assert
    # Without this a solve that failed early would allocate nothing and pass.
    assert measured["status"] == JobStatus.SUCCEEDED.value, measured["outcome"]
    peak = measured["peak"]
    assert isinstance(peak, int)
    assert peak < _BOUND, f"peak {peak} bytes, bound {_BOUND}"


def test_the_bound_is_below_one_python_object_per_number() -> None:
    """Guards the bound above: raised past this figure it would pass with the old path."""
    assert _BOUND < _A_PYTHON_OBJECT_PER_NUMBER
