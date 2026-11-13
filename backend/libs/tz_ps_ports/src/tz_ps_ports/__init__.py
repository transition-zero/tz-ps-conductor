"""The plug-in contracts a framework implements, and the exceptions they raise."""

from __future__ import annotations

import logging

from tz_ps_ports.errors import (
    DuplicateHandoverKeyError,
    LoadFailureReason,
    NetworkLoadError,
    ObjectNotFoundError,
    ProvisioningError,
    SolveCancelledError,
    SolveError,
    StepNotRecordedError,
    TransientSolveError,
    UnknownScheduledJobError,
)
from tz_ps_ports.executor import Executor, ImportExecutor, WorkflowRunExecutor
from tz_ps_ports.file_loader import FILE_LOADER_ENTRY_POINT_GROUP, FileLoader, SeriesFileLoader
from tz_ps_ports.file_writer import FILE_WRITER_ENTRY_POINT_GROUP, FileWriter, NetworkWriteError
from tz_ps_ports.import_steps import ImportSteps
from tz_ps_ports.library_loggers import LIBRARY_LOGGER_ENTRY_POINT_GROUP
from tz_ps_ports.log_context import build_log_context, set_log_context
from tz_ps_ports.measures_steps import MeasuresSteps, MeasuresWritten
from tz_ps_ports.network_handover import NetworkHandover
from tz_ps_ports.object_store import ObjectStore
from tz_ps_ports.scheduled_jobs import ScheduledJob, ScheduledJobs
from tz_ps_ports.solve_steps import Published, SolveAttempt, SolveSteps, SolveTask
from tz_ps_ports.solver import (
    DEFAULT_LOG_POLL_SECONDS,
    MeasuresRequest,
    MeasuresRequestRecord,
    MeasuresWriter,
    Provisioner,
    ProvisioningGuide,
    RuntimeAllowances,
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
    StoppableSolver,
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
    "ProvisioningGuide",
    "Provisioner",
    "StoppableSolver",
    "SolverFactory",
    "SolverDependencies",
    "RuntimeAllowances",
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
    "ImportExecutor",
    "WorkflowRunExecutor",
    "WorkflowRuns",
    "ImportSteps",
    "MeasuresSteps",
    "MeasuresWritten",
    "ScheduledJob",
    "ScheduledJobs",
    "StepRecorder",
    "InProcessStepRecorder",
    "StepNotRecordedError",
    "FileLoader",
    "SeriesFileLoader",
    "FILE_LOADER_ENTRY_POINT_GROUP",
    "FileWriter",
    "FILE_WRITER_ENTRY_POINT_GROUP",
    "NetworkWriteError",
    "LIBRARY_LOGGER_ENTRY_POINT_GROUP",
    "LoadFailureReason",
    "DuplicateHandoverKeyError",
    "NetworkLoadError",
    "ObjectNotFoundError",
    "ProvisioningError",
    "SolveCancellation",
    "SolveCancelledError",
    "SolveError",
    "TransientSolveError",
    "UnknownScheduledJobError",
    "set_log_context",
    "build_log_context",
]
