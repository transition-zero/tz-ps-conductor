"""A process that starts a solve process which only beats, then waits inside it, so a test
can kill this process and watch the beats stop.

Run: python -m tz_ps_testing.solve_process_parent <state directory>
"""

from __future__ import annotations

import functools
import sys
from pathlib import Path

from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solve_process_stand_ins import ROOMY_MEMORY_LIMIT_BYTES, beat_into

HEARTBEAT = "heartbeat"
_POLL_SECONDS = 0.05


class _Unused:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve runs in the solve process")


def _build_handover(store: InMemoryObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def main(state_directory: Path) -> None:
    target = functools.partial(beat_into, state_directory / HEARTBEAT)
    settings = SolveProcessSettings(
        target, state_directory / "work", ROOMY_MEMORY_LIMIT_BYTES, _POLL_SECONDS
    )
    store = InMemoryObjectStore()
    LocalProcessSolver(_Unused(), settings).solve(
        SolveRequest(
            "run-1",
            {},
            _build_handover(store, "input"),
            _build_handover(store, "output"),
            method="optimize",
        )
    )


if __name__ == "__main__":
    main(Path(sys.argv[1]))
