from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from tz_ps_models import HandoverKeys, ObjectKey

from tz_ps_workflow._engine import CurrentStep

WORKFLOW_RUN_PREFIX: Final = "workflow-run"

_TOPOLOGY: Final = "topology.json"

_SERIES: Final = "series.parquet"


@dataclass(frozen=True)
class SolveHandovers:
    input: HandoverKeys
    target: HandoverKeys
    idempotency_key: str


def build_solve_handovers(current: CurrentStep) -> SolveHandovers:
    """From the run id and the step key alone, so a replay writes the same objects and gets
    the same run."""
    prefix = f"{WORKFLOW_RUN_PREFIX}/{current.workflow_run_id}/{current.step_key}"
    return SolveHandovers(
        input=_build_keys(f"{prefix}/input"),
        target=_build_keys(f"{prefix}/output"),
        idempotency_key=f"workflow:{current.workflow_run_id}:{current.step_key}",
    )


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/{_TOPOLOGY}"), series=ObjectKey(f"{prefix}/{_SERIES}")
    )
