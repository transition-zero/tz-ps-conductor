"""Boundary primitives: the job correlation id and the failure vocabulary."""

from __future__ import annotations

from enum import Enum
from typing import NewType

# Opaque correlation id linking a submission to its later completion.
JobId = NewType("JobId", str)


class FailureReason(Enum):
    """Why a job failed — a closed vocabulary; ``UNKNOWN`` requires a custom detail."""

    INFEASIBLE = "infeasible"
    TIMED_OUT = "timed_out"
    SOLVER_NOT_PROVISIONED = "solver_not_provisioned"
    TRANSPORT_NOT_CONFIGURED = "transport_not_configured"
    NO_SOLVER_FOUND = "no_solver_found"
    DISPATCH_ERROR = "dispatch_error"
    SOLVER_ERROR = "solver_error"
    UNKNOWN = "unknown"
