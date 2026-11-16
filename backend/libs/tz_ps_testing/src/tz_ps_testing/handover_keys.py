from __future__ import annotations

from tz_ps_models import HandoverKeys, ObjectKey


def build_handover_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


def build_handover_keys_with_run_values(prefix: str) -> HandoverKeys:
    return build_handover_keys(prefix).model_copy(
        update={"run_values": ObjectKey(f"{prefix}/run_values.parquet")}
    )
