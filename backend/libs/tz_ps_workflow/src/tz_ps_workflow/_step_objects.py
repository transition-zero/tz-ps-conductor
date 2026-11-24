from __future__ import annotations

from typing import Final

from tz_ps_models import HandoverKeys, ObjectKey

_WORKFLOW_RUN_PREFIX: Final = "workflow-run"

_TOPOLOGY: Final = "topology.json"

_SERIES: Final = "series.parquet"

_RUN_VALUES: Final = "run_values.parquet"


def build_run_prefix(run_id: str) -> str:
    """Every object that one run owns is under this, and no object of another run is."""
    return f"{_WORKFLOW_RUN_PREFIX}/{run_id}"


def build_step_prefix(run_id: str, step_key: str) -> str:
    """From the run id and the step key alone, so a replay finds the same objects."""
    return f"{build_run_prefix(run_id)}/{step_key}"


def build_handover_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/{_TOPOLOGY}"), series=ObjectKey(f"{prefix}/{_SERIES}")
    )


def build_handover_keys_with_run_values(prefix: str) -> HandoverKeys:
    return build_handover_keys(prefix).model_copy(
        update={"run_values": ObjectKey(f"{prefix}/{_RUN_VALUES}")}
    )
