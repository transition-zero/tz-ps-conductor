"""One solve, in a process of its own: ``python -m tz_ps_composer.solve_process <directory>``.

``tz_ps_runner.ProcessSolver`` starts it and owns the directory. The process exits when
its stdin closes, which is how it learns that the process that started it is gone: a
solve left running then would write to the objects its recovered attempt writes.
"""

from __future__ import annotations

import importlib.metadata
import logging
import os
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import FailureReason, NamedModel
from tz_ps_ports import (
    NetworkHandover,
    SolveError,
    Solver,
    SolverDependencies,
    SolveRequest,
    TransientSolveError,
)
from tz_ps_runner import SolverRegistry
from tz_ps_runner.process_files import (
    FileSolverLog,
    ProcessRequest,
    ProcessResult,
    Refused,
    Solved,
    Transient,
    build_out_of_memory,
    read_request,
    write_result,
)

from tz_ps_composer.compute_config import ComputeConfig
from tz_ps_composer.dependencies import build_object_store, discover_frameworks, get_config
from tz_ps_composer.logging_config import LoggingConfig, configure_logging
from tz_ps_composer.memory_limit import limit_memory

PARENT_GONE_EXIT_CODE = 3
SOLVE_RUNTIME_ENTRY_POINT_GROUP = "tz_ps_composer.solve_runtimes"
"""Each solver names, under its framework's name in any case, the module whose import loads
every library its solve needs, so this process can import it before the memory limit."""
_READ_SIZE = 1024

logger = logging.getLogger(__name__)


def main(directory: Path) -> None:
    exit_when_stdin_closes()
    # The file handler rotates, and two processes must not rotate one file.
    configure_logging(get_config(LoggingConfig).model_copy(update={"file": None}))
    # Discovered here, so the lazy discovery never configures logging again.
    discover_frameworks()
    request = read_request(directory)
    write_result(directory, solve(request, directory))


def exit_when_stdin_closes() -> None:
    threading.Thread(target=_exit_at_end_of_stdin, name="stdin-watch", daemon=True).start()


def _exit_at_end_of_stdin() -> None:
    _wait_for_stdin_to_close()
    os._exit(PARENT_GONE_EXIT_CODE)


if sys.platform == "win32":
    import ctypes
    import msvcrt
    import time
    from ctypes import wintypes

    _PIPE_POLL_SECONDS = 0.2

    def _wait_for_stdin_to_close() -> None:
        # Polled, never read: a read waiting on the pipe blocks every other call on it, and
        # the C runtime of each library that loads asks stdin for its type.
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.PeekNamedPipe.argtypes = [wintypes.HANDLE, *[ctypes.c_void_p] * 5]
        handle = msvcrt.get_osfhandle(sys.stdin.fileno())
        while kernel32.PeekNamedPipe(handle, None, 0, None, None, None):
            time.sleep(_PIPE_POLL_SECONDS)

else:

    def _wait_for_stdin_to_close() -> None:
        # The raw descriptor, not sys.stdin: a thread blocked in a buffered read holds its
        # lock, and the interpreter aborts when it cannot take that lock at a normal exit.
        while os.read(sys.stdin.fileno(), _READ_SIZE):
            pass


def solve(request: ProcessRequest, directory: Path) -> ProcessResult:
    """Do not narrow the guard: an escape writes no result, and the starting process
    then reports a fault with no cause."""
    limit_bytes = get_config(ComputeConfig).solve_memory_limit_bytes
    try:
        return _solve_under_the_limit(_prepare(request, directory), limit_bytes)
    except TransientSolveError as failure:
        return Transient(detail=failure.detail)
    except SolveError as failure:
        return Refused(reason=failure.reason, detail=failure.detail)
    except Exception as failure:
        logger.exception("the solve process failed for solve %r", request.solve_id)
        return Refused(
            reason=FailureReason.SOLVER_ERROR, detail=f"{type(failure).__name__}: {failure}"
        )


@dataclass(frozen=True)
class _PreparedSolve:
    solver: Solver
    request: SolveRequest


def _prepare(request: ProcessRequest, directory: Path) -> _PreparedSolve:
    dependencies = _build_solver_dependencies(directory)
    store = dependencies.object_store
    solver = SolverRegistry(dependencies).get_solver(request.framework)
    _load_solve_runtime(request.framework)
    solve_request = SolveRequest(
        solve_id=request.solve_id,
        params=request.params,
        input_handover=NetworkHandover.build_from_record(request.input_handover, store),
        output_handover=NetworkHandover.build_from_record(request.output_handover, store),
        log=FileSolverLog(directory),
    )
    return _PreparedSolve(solver, solve_request)


def _load_solve_runtime(framework: str) -> None:
    # Before limit_memory: a library loaded under the limit can fail to reserve its memory,
    # and OpenBLAS then ends the process.
    name = NamedModel.normalise_name(framework, "framework name")
    for entry_point in importlib.metadata.entry_points(group=SOLVE_RUNTIME_ENTRY_POINT_GROUP):
        if NamedModel.normalise_name(entry_point.name) == name:
            entry_point.load()


def _build_solver_dependencies(directory: Path) -> SolverDependencies:
    """The solve's own directory is its spill directory, so a solver that clears its
    scratch space when it is created clears no other solve's."""
    return SolverDependencies(
        build_object_store(get_config(StorageConfig)),
        get_config(ComputeConfig).build_limits_in(directory),
        get_config(DurableConfig).log_poll_seconds,
    )


def _solve_under_the_limit(prepared: _PreparedSolve, limit_bytes: int) -> ProcessResult:
    limit_memory(limit_bytes)
    try:
        prepared.solver.solve(prepared.request)
    except MemoryError:
        return build_out_of_memory(limit_bytes)
    return Solved()


if __name__ == "__main__":
    main(Path(sys.argv[1]))
