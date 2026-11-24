from __future__ import annotations

import logging
from dataclasses import dataclass

from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import ObjectStore

from tz_ps_workflow._engine import CurrentStep
from tz_ps_workflow._step_objects import build_handover_keys, build_step_prefix

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SolveHandovers:
    input: HandoverKeys
    target: HandoverKeys
    idempotency_key: str


def discard_solve_input(keys: HandoverKeys, object_store: ObjectStore) -> None:
    """The solve has its outcome, and a replay gets the same run through its idempotency
    key, so it writes the input again only when there is no run to answer it. A store that
    cannot free the input must not change the outcome of the step, so this raises nothing.
    The engine's sweep reaches an input only through a recorded output, so a step that
    fails frees its own. Each object is freed on its own, so a store that refuses one
    still frees the other."""
    _discard_object(keys.topology, object_store)
    _discard_object(keys.series, object_store)


def _discard_object(key: ObjectKey, object_store: ObjectStore) -> None:
    try:
        object_store.discard(key)
    except Exception as error:
        logger.warning("the input of a solve was not discarded: %s", error)


def build_solve_handovers(current: CurrentStep) -> SolveHandovers:
    """A replay writes the same objects and gets the same run."""
    prefix = build_step_prefix(current.workflow_run_id, current.step_key)
    return SolveHandovers(
        input=build_handover_keys(f"{prefix}/input"),
        target=build_handover_keys(f"{prefix}/output"),
        idempotency_key=f"workflow:{current.workflow_run_id}:{current.step_key}",
    )
