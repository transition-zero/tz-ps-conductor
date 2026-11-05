"""What the runtime's exit status means for the run."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Final

from tz_ps_models import FailureReason
from tz_ps_ports import RuntimeAllowances, SolveError

from tz_ps_solver_sienna.launcher import RuntimeExit
from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES

RESULT: Final = "result.json"

# The runtime's exit statuses, which backend/runtimes/sienna/src/SiennaRuntime.jl defines.
_OPTIMAL: Final = 0
_INFEASIBLE: Final = 2
_TIME_LIMIT: Final = 3
_OUT_OF_MEMORY: Final = 4
# How subprocess reports a process that signal 9, SIGKILL, ended.
_KILLED: Final = -9

_BYTES_PER_MIB: Final = 1024**2
_BYTES_PER_GIB: Final = 1024**3


def read_result(run_directory: Path) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((run_directory / RESULT).read_text(encoding="utf-8"))
    return loaded


def raise_for_exit(
    exit: RuntimeExit,
    run_directory: Path,
    memory_limit_bytes: int | None,
) -> None:
    """Returns for an optimal solve, and raises the run's failure for any other exit.
    ``memory_limit_bytes`` is the runtime's own, or ``None`` when none applies."""
    if exit.code == _OPTIMAL:
        return
    if exit.code == _INFEASIBLE:
        raise SolveError(FailureReason.INFEASIBLE, _read_highs_detail(run_directory, "infeasible"))
    if exit.code == _TIME_LIMIT:
        detail = _read_highs_detail(run_directory, "stopped at its time limit")
        raise SolveError(FailureReason.TIMED_OUT, detail)
    if exit.code == _OUT_OF_MEMORY:
        raise SolveError(
            FailureReason.OUT_OF_MEMORY, build_out_of_memory_detail(memory_limit_bytes)
        )
    raise SolveError(FailureReason.SOLVER_ERROR, _build_failure_detail(exit))


def validate_memory_limit(allowances: RuntimeAllowances) -> None:
    """Below the minimum the runtime fails to start, or hangs, so the run is refused before
    Julia starts."""
    limit = allowances.solve_memory_limit_bytes
    if limit is None or limit >= MINIMUM_SOLVE_MEMORY_LIMIT_BYTES:
        return
    raise SolveError(
        FailureReason.SOLVER_ERROR,
        f"compute.solve_memory_limit_bytes is {limit} ({_build_bytes_text(limit)}); the Sienna "
        f"runtime needs at least {MINIMUM_SOLVE_MEMORY_LIMIT_BYTES // _BYTES_PER_GIB} GiB",
    )


def _read_highs_detail(run_directory: Path, outcome: str) -> str:
    try:
        result = read_result(run_directory)
    except (OSError, ValueError):
        return f"HiGHS found the network {outcome}"
    return (
        f"HiGHS found the network {outcome}: status {result.get('status')}, "
        f"HiGHS model status {result.get('highs_model_status')}"
    )


def build_out_of_memory_detail(memory_limit_bytes: int | None) -> str:
    if memory_limit_bytes is None:
        return "the Sienna runtime ran out of memory"
    return (
        "the Sienna runtime ran out of memory under its memory limit of "
        f"{_build_bytes_text(memory_limit_bytes)}"
    )


def _build_failure_detail(exit: RuntimeExit) -> str:
    if exit.code == _KILLED:
        cause = (
            "the Sienna runtime was killed with SIGKILL before it wrote its results; the "
            "operating system sends SIGKILL when the machine runs out of memory"
        )
    else:
        cause = (
            f"the Sienna runtime exited with exit status {exit.code} before it wrote its results"
        )
    if not exit.tail:
        return cause
    return f"{cause}. The last lines of its log:\n" + "\n".join(exit.tail)


def _build_bytes_text(count: int) -> str:
    if count >= _BYTES_PER_GIB:
        return f"{count / _BYTES_PER_GIB:.1f} GiB"
    return f"{count / _BYTES_PER_MIB:.1f} MiB"
