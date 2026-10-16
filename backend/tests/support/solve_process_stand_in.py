"""The stand-in targets the cancel tests start in place of the real solve.

``endless`` beats until its process ends, so a heartbeat file that stops growing shows
that the process is gone; ``transient`` fails each attempt with a transient error.
"""

from __future__ import annotations

from tz_ps_runner.process_solver import SolveProcessTarget
from tz_ps_testing.solve_process_stand_ins import (
    ATTEMPTS,
    HEARTBEATS,
    beat_under_the_storage_root,
    fail_once_under_the_storage_root,
)

__all__ = ["ATTEMPTS", "HEARTBEATS", "TARGET_BY_MODE", "beat"]

beat = beat_under_the_storage_root

TARGET_BY_MODE: dict[str, SolveProcessTarget] = {
    "endless": beat_under_the_storage_root,
    "transient": fail_once_under_the_storage_root,
}
