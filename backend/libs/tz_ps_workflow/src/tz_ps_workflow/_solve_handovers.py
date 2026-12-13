from __future__ import annotations

import logging
from dataclasses import dataclass

from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ObjectStore

from tz_ps_workflow._engine import CurrentStep
from tz_ps_workflow._step_objects import (
    OUTPUT_FOLDER,
    build_handover_keys,
    build_handover_keys_with_run_values,
    build_step_prefix,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SolveHandovers:
    input: HandoverKeys
    target: HandoverKeys
    idempotency_key: str

    @property
    def target_without_run_values(self) -> HandoverKeys:
        return self.target.model_copy(update={"run_values": None})


def discard_solve_handover(keys: HandoverKeys, object_store: ObjectStore) -> None:
    """Best effort: raises nothing, and a store that refuses one object still frees the
    other."""
    _discard_object(keys.topology, object_store)
    _discard_object(keys.series, object_store)


def _discard_object(key: ObjectKey, object_store: ObjectStore) -> None:
    try:
        object_store.discard(key)
    except Exception as error:
        logger.warning("a handover of a solve was not discarded: %s", error)


def build_solve_handovers(current: CurrentStep) -> SolveHandovers:
    """A replay writes the same objects and gets the same run."""
    prefix = build_step_prefix(current.workflow_run_id, current.step_key)
    return SolveHandovers(
        input=build_handover_keys(f"{prefix}/input"),
        target=build_handover_keys_with_run_values(f"{prefix}/{OUTPUT_FOLDER}"),
        idempotency_key=f"workflow:{current.workflow_run_id}:{current.step_key}",
    )
