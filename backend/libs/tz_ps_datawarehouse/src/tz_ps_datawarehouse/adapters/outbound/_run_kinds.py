"""A run's input and target, one column for each field. The columns of one kind are null
for every other kind."""

from __future__ import annotations

from typing import Any

from pydantic import TypeAdapter
from sqlalchemy import Row
from tz_ps_models import (
    HandoverKeys,
    HandoverTarget,
    ObjectKey,
    RunInput,
    RunTarget,
    StoredVersionInput,
)

# The ``kind`` that HandoverInput and HandoverTarget both write.
_HANDOVER_KIND = "handover"

_RUN_INPUT: TypeAdapter[RunInput] = TypeAdapter(RunInput)

_RUN_TARGET: TypeAdapter[RunTarget] = TypeAdapter(RunTarget)

_NO_INPUT_FIELDS: dict[str, str | None] = {
    "network_project": None,
    "network_name": None,
    "network_version_id": None,
    "input_framework": None,
    "input_topology_key": None,
    "input_series_key": None,
    "input_run_values_key": None,
}


def serialize_run_input(input: RunInput) -> dict[str, str | None]:
    return {"input_kind": input.kind, **_NO_INPUT_FIELDS, **_serialize_input_fields(input)}


def _serialize_input_fields(input: RunInput) -> dict[str, str | None]:
    if isinstance(input, StoredVersionInput):
        network = input.network
        return {
            "network_project": network.project,
            "network_name": network.name,
            "network_version_id": network.version_id,
        }
    return {
        "input_framework": input.framework,
        "input_topology_key": input.keys.topology,
        "input_series_key": input.keys.series,
        "input_run_values_key": input.keys.run_values,
    }


def serialize_run_target(target: RunTarget) -> dict[str, str | None]:
    keys = target.keys if isinstance(target, HandoverTarget) else None
    return {
        "target_kind": target.kind,
        "target_topology_key": None if keys is None else keys.topology,
        "target_series_key": None if keys is None else keys.series,
        "target_run_values_key": None if keys is None else keys.run_values,
    }


def build_run_input(row: Row[Any]) -> RunInput:
    # Validated by its kind, so a kind this code does not know raises rather than reads
    # as a stored version.
    return _RUN_INPUT.validate_python({"kind": row.input_kind, **_build_input_fields(row)})


def _build_input_fields(row: Row[Any]) -> dict[str, object]:
    if row.input_kind == _HANDOVER_KIND:
        return {
            "framework": row.input_framework,
            "keys": _build_keys(
                row.input_topology_key, row.input_series_key, row.input_run_values_key
            ),
        }
    network = {
        "project": row.network_project,
        "name": row.network_name,
        "version_id": row.network_version_id,
    }
    return {"network": network}


def build_run_target(row: Row[Any]) -> RunTarget:
    return _RUN_TARGET.validate_python({"kind": row.target_kind, **_build_target_fields(row)})


def _build_target_fields(row: Row[Any]) -> dict[str, object]:
    if row.target_kind == _HANDOVER_KIND:
        return {
            "keys": _build_keys(
                row.target_topology_key, row.target_series_key, row.target_run_values_key
            )
        }
    return {}


def _build_keys(topology: str, series: str, run_values: str | None) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(topology),
        series=ObjectKey(series),
        run_values=None if run_values is None else ObjectKey(run_values),
    )
