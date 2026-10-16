"""Parent process for the test that kills the process a solve process belongs to: start a
solve whose process only beats, then wait inside it so the test can kill this process.

Run: python solve_process_parent.py <state_dir>

The solve process appends to ``HEARTBEAT`` every few hundredths of a second, so a file
that stops growing shows that the process is gone on every platform.
"""

from __future__ import annotations

import sys
from pathlib import Path

from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_runner import ProcessSolver, SolveProcessSettings
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

HEARTBEAT = "heartbeat"
_LIMIT_BYTES = 4 * 1024**3
_POLL_SECONDS = 0.05

_BEATING_PROCESS = """
import sys
import time
from pathlib import Path

from tz_ps_composer.solve_process import exit_when_stdin_closes

exit_when_stdin_closes()
while True:
    with Path({heartbeat!r}).open("a") as heartbeat:
        heartbeat.write(".")
    time.sleep(0.02)
"""


class _Unused:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve runs in the solve process")


def _handover(store: InMemoryObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def main(state_dir: Path) -> None:
    script = _BEATING_PROCESS.format(heartbeat=str(state_dir / HEARTBEAT))
    settings = SolveProcessSettings(
        (sys.executable, "-c", script), _LIMIT_BYTES, state_dir / "work", _POLL_SECONDS
    )
    store = InMemoryObjectStore()
    ProcessSolver(_Unused(), settings).solve(
        SolveRequest("run-1", {}, _handover(store, "input"), _handover(store, "output"))
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]))
