"""The plug-in contracts a framework implements, and the exceptions they raise."""

from __future__ import annotations

import logging

from tz_ps_ports.errors import (
    DuplicateHandoverKeyError,
    LoadFailureReason,
    NetworkLoadError,
    ObjectNotFoundError,
    SolveCancelledError,
    SolveError,
    StepNotRecordedError,
    TransientSolveError,
    UnknownScheduledJobError,
    UnwritableNetworkError,
    WorkflowRunStoppedError,
)
from tz_ps_ports.executor import Executor, ExportExecutor, ImportExecutor, WorkflowRunExecutor
from tz_ps_ports.export_steps import ExportSteps
from tz_ps_ports.figures_steps import FiguresSteps, FiguresWritten
from tz_ps_ports.import_steps import ImportSteps
from tz_ps_ports.library_loggers import LIBRARY_LOGGER_ENTRY_POINT_GROUP
from tz_ps_ports.log_context import build_log_context, set_log_context
from tz_ps_ports.measures_steps import MeasuresSteps, MeasuresWritten
from tz_ps_ports.network_file_format import (
    NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
    NetworkFileFormat,
    NetworkFileReader,
    NetworkFileWriter,
)
from tz_ps_ports.network_handover import NetworkHandover
from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.scheduled_jobs import ScheduledJob, ScheduledJobs
from tz_ps_ports.solve_steps import Published, SolveAttempt, SolveSteps, SolveTask
from tz_ps_ports.solver import (
    DEFAULT_LOG_POLL_SECONDS,
    MeasuresRequest,
    MeasuresRequestRecord,
    MeasuresWriter,
    SolveCancellation,
    SolvedResponse,
    SolveErrorResponse,
    SolveLimits,
    SolveOptionsBuilder,
    Solver,
    SolverDependencies,
    SolveRequest,
    SolveRequestRecord,
    SolveResponse,
    SolverFactory,
    SolverLog,
    TransientSolveErrorResponse,
)
from tz_ps_ports.step_recorder import InProcessStepRecorder, StepRecorder
from tz_ps_ports.stored_object import StoredObject
from tz_ps_ports.streams import SeekableBinaryStream, WritableBinaryStream
from tz_ps_ports.workflow_runs import WorkflowRunDeletions, WorkflowRuns

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "DEFAULT_LOG_POLL_SECONDS",
    "DuplicateHandoverKeyError",
    "Executor",
    "ExportExecutor",
    "ExportSteps",
    "FiguresSteps",
    "FiguresWritten",
    "ImportExecutor",
    "ImportSteps",
    "InProcessStepRecorder",
    "LIBRARY_LOGGER_ENTRY_POINT_GROUP",
    "LoadFailureReason",
    "MeasuresRequest",
    "MeasuresRequestRecord",
    "MeasuresSteps",
    "MeasuresWriter",
    "MeasuresWritten",
    "NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP",
    "NetworkFileFormat",
    "NetworkFileReader",
    "NetworkFileWriter",
    "NetworkHandover",
    "NetworkLoadError",
    "ObjectNotFoundError",
    "ObjectStore",
    "Published",
    "ScheduledJob",
    "ScheduledJobs",
    "SeekableBinaryStream",
    "SolveAttempt",
    "SolveCancellation",
    "SolveCancelledError",
    "SolveError",
    "SolveErrorResponse",
    "SolveLimits",
    "SolveOptionsBuilder",
    "SolveRequest",
    "SolveRequestRecord",
    "SolveResponse",
    "SolveSteps",
    "SolveTask",
    "SolvedResponse",
    "Solver",
    "SolverDependencies",
    "SolverFactory",
    "SolverLog",
    "StepNotRecordedError",
    "StepRecorder",
    "StoredObject",
    "TransientSolveError",
    "TransientSolveErrorResponse",
    "UnknownScheduledJobError",
    "UnwritableNetworkError",
    "WorkflowRunDeletions",
    "WorkflowRunExecutor",
    "WorkflowRunStoppedError",
    "WorkflowRuns",
    "WritableBinaryStream",
    "build_log_context",
    "set_log_context",
]
