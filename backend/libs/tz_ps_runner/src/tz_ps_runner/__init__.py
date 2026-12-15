"""The execution layer: fire-and-forget model solving."""

from __future__ import annotations

import logging

from tz_ps_models import (
    FailureReason,
    Job,
    JobStatus,
    NetworkRef,
    Outcome,
    RecordResult,
)
from tz_ps_ports import Executor, SolveError, Solver

from tz_ps_runner.errors import (
    HandoverKeyReservedError,
    HandoverKeySharedError,
    ResultNotStoredError,
    RunCancelledError,
    RunFinishedError,
    RunHasNoResultsError,
    RunNotFinishedError,
    RunTargetMismatchError,
    RunWritingResultsError,
    RunWroteNoResultsError,
    UnknownSolverError,
)
from tz_ps_runner.handover import (
    HandoverSpace,
    build_measures_work_id,
    discard_orphan_handovers,
)
from tz_ps_runner.local_process_solver import (
    LocalProcessExporter,
    LocalProcessSolver,
    SolveProcessSettings,
    discard_left_solve_directories,
)
from tz_ps_runner.process_work import (
    ExportFileRecord,
    PreparedExport,
    PreparedExportFactory,
    PreparedMeasures,
    PreparedMeasuresFactory,
    PreparedSolve,
    PreparedSolveFactory,
    PreparedWork,
    ProcessRecord,
    SolveProcessLog,
)
from tz_ps_runner.registry import SolverRegistry
from tz_ps_runner.run_names import RunNetworkNames
from tz_ps_runner.runner import AttemptCompletion, Runner
from tz_ps_runner.solve_run import SolveRun
from tz_ps_runner.solves_in_this_process import (
    start_solves_in_this_process,
    stop_solves_in_this_process,
)
from tz_ps_runner.worker import LocalSolveWorker

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "AttemptCompletion",
    "Job",
    "JobStatus",
    "NetworkRef",
    "RecordResult",
    "FailureReason",
    "Outcome",
    "SolveError",
    "HandoverKeyReservedError",
    "HandoverKeySharedError",
    "ResultNotStoredError",
    "RunCancelledError",
    "RunFinishedError",
    "RunHasNoResultsError",
    "RunNotFinishedError",
    "RunWroteNoResultsError",
    "RunTargetMismatchError",
    "RunWritingResultsError",
    "UnknownSolverError",
    "Solver",
    "Executor",
    "HandoverSpace",
    "build_measures_work_id",
    "discard_orphan_handovers",
    "discard_left_solve_directories",
    "ExportFileRecord",
    "LocalProcessExporter",
    "LocalProcessSolver",
    "PreparedExport",
    "PreparedExportFactory",
    "PreparedMeasures",
    "PreparedMeasuresFactory",
    "PreparedSolve",
    "PreparedSolveFactory",
    "PreparedWork",
    "ProcessRecord",
    "SolveProcessLog",
    "SolveProcessSettings",
    "LocalSolveWorker",
    "Runner",
    "RunNetworkNames",
    "SolveRun",
    "SolverRegistry",
    "start_solves_in_this_process",
    "stop_solves_in_this_process",
]
