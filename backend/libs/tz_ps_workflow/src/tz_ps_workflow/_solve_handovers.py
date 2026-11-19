from __future__ import annotations

from dataclasses import dataclass

from tz_ps_models import HandoverKeys

from tz_ps_conductor.dependencies import get_object_store
from tz_ps_workflow._engine import CurrentStep
from tz_ps_workflow._step_objects import (
    build_handover_keys,
    build_handover_keys_with_run_values,
    build_step_prefix,
)


@dataclass(frozen=True)
class SolveHandovers:
    input: HandoverKeys
    target: HandoverKeys
    idempotency_key: str

    @property
    def target_without_run_values(self) -> HandoverKeys:
        return self.target.model_copy(update={"run_values": None})


def discard_solve_input(keys: HandoverKeys) -> None:
    """The solve has its outcome, and a replay gets the same run through its idempotency
    key, so it writes the input again only when there is no run to answer it."""
    object_store = get_object_store()
    object_store.discard(keys.topology)
    object_store.discard(keys.series)


def build_solve_handovers(current: CurrentStep) -> SolveHandovers:
    """A replay writes the same objects and gets the same run."""
    prefix = build_step_prefix(current.workflow_run_id, current.step_key)
    return SolveHandovers(
        input=build_handover_keys(f"{prefix}/input"),
        target=build_handover_keys_with_run_values(f"{prefix}/output"),
        idempotency_key=f"workflow:{current.workflow_run_id}:{current.step_key}",
    )
