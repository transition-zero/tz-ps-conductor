"""The input handover as the network model the run directory's document is built from:
the document's statics, with each series of the parquet put back on its component."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from tz_ps_models import NetworkModel
from tz_ps_ports import NetworkHandover, SolveLimits
from tz_ps_solver_support import open_connection, read_input_document, read_wide_frames


@dataclass(frozen=True)
class InputModel:
    model: NetworkModel
    timesteps: list[str]
    """The labels as the document writes them, which the outputs are indexed by."""


def read_input_model(handover: NetworkHandover, limits: SolveLimits | None) -> InputModel:
    document = read_input_document(handover)
    with open_connection(handover, limits) as connection:
        series = [
            _build_series_entry(wide.component_type, str(name), wide.attribute, column)
            for wide in read_wide_frames(connection, document.timesteps)
            for name, column in wide.frame.items()
        ]
    dumped = document.model.model_dump(mode="json")
    dumped["parameters"] = [*dumped["parameters"], *series]
    return InputModel(NetworkModel.model_validate(dumped), document.timesteps)


def _build_series_entry(
    component_type: str, component_name: str, attribute: str, values: Iterable[Any]
) -> dict[str, Any]:
    return {
        "component_type": component_type,
        "component_name": component_name,
        "attribute": attribute,
        "values": [float(value) for value in values],
    }
