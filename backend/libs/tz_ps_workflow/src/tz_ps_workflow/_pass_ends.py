from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

from tz_ps_models import StepRecord, StepStatus

_STATUSES_IN_ORDER: Final = (
    StepStatus.FAILED,
    StepStatus.RUNNING,
    StepStatus.CANCELLED,
    StepStatus.STOPPED,
    StepStatus.INFEASIBLE,
    StepStatus.NOT_CONVERGED,
)


@dataclass(frozen=True)
class PassEnd:
    status: StepStatus
    detail: str | None


def build_pass_end(steps: Sequence[StepRecord], ended: StepStatus) -> PassEnd:
    """``steps`` are the rows of the steps of the pass and of each loop in it, but not of
    anything inside that loop, and ``ended`` is how the pass ended. The status is the first of
    failed, running, cancelled, stopped, infeasible and not_converged that ``ended`` or a step
    has, and otherwise succeeded. The detail is the detail of the first step with that status."""
    statuses = {ended, *(step.status for step in steps)}
    status = next((held for held in _STATUSES_IN_ORDER if held in statuses), StepStatus.SUCCEEDED)
    detail = next((step.detail for step in steps if step.status is status), None)
    return PassEnd(status, detail)
