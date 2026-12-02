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
)
from tz_ps_ports.executor import Executor, ExportExecutor, ImportExecutor, WorkflowRunExecutor
from tz_ps_ports.export_steps import ExportSteps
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
from tz_ps_ports.workflow_runs import WorkflowRuns

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "ObjectStore",
    "SeekableBinaryStream",
    "WritableBinaryStream",
    "NetworkHandover",
    "StoredObject",
    "Solver",
    "SolveOptionsBuilder",
    "SolverFactory",
    "SolverDependencies",
    "SolveRequest",
    "SolveRequestRecord",
    "MeasuresRequest",
    "MeasuresRequestRecord",
    "MeasuresWriter",
    "SolveResponse",
    "SolvedResponse",
    "SolveErrorResponse",
    "TransientSolveErrorResponse",
    "SolverLog",
    "DEFAULT_LOG_POLL_SECONDS",
    "SolveLimits",
    "SolveSteps",
    "SolveTask",
    "SolveAttempt",
    "Published",
    "Executor",
    "ExportExecutor",
    "ImportExecutor",
    "WorkflowRunExecutor",
    "WorkflowRuns",
    "ExportSteps",
    "ImportSteps",
    "MeasuresSteps",
    "MeasuresWritten",
    "ScheduledJob",
    "ScheduledJobs",
    "StepRecorder",
    "InProcessStepRecorder",
    "StepNotRecordedError",
    "NetworkFileFormat",
    "NetworkFileReader",
    "NetworkFileWriter",
    "NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP",
    "LIBRARY_LOGGER_ENTRY_POINT_GROUP",
    "LoadFailureReason",
    "DuplicateHandoverKeyError",
    "NetworkLoadError",
    "ObjectNotFoundError",
    "SolveCancellation",
    "SolveCancelledError",
    "SolveError",
    "TransientSolveError",
    "UnknownScheduledJobError",
    "UnwritableNetworkError",
    "set_log_context",
    "build_log_context",
]
