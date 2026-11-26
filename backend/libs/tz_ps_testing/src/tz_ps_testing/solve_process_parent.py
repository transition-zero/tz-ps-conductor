"""A process that starts a solve process which only beats, then waits inside it, so a test
can kill this process and watch the beats stop.

Run: python -m tz_ps_testing.solve_process_parent <state directory> [with-a-child]

With ``with-a-child`` the solve process first starts a child process that beats into
``CHILD_HEARTBEAT`` of ``solve_process_stand_ins``.
"""

from __future__ import annotations

import functools
import sys
from pathlib import Path

from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandover, SolveRequest
from tz_ps_runner import LocalProcessSolver, PreparedSolveFactory, SolveProcessSettings
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solve_process_stand_ins import (
    ROOMY_MEMORY_LIMIT_BYTES,
    beat_into,
    start_a_child_then_beat,
)

HEARTBEAT = "heartbeat"
GRACE_SECONDS = 2.0
WITH_A_CHILD = "with-a-child"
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


def main(state_directory: Path, *, with_a_child: bool = False) -> None:
    target: PreparedSolveFactory = (
        functools.partial(start_a_child_then_beat, state_directory, "end")
        if with_a_child
        else functools.partial(beat_into, state_directory / HEARTBEAT)
    )
    settings = SolveProcessSettings(
        target,
        state_directory / "work",
        ROOMY_MEMORY_LIMIT_BYTES,
        _POLL_SECONDS,
        grace_seconds=GRACE_SECONDS,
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
    main(Path(sys.argv[1]), with_a_child=sys.argv[2:] == [WITH_A_CHILD])
