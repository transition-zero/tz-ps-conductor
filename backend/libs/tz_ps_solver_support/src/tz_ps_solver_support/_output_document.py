"""What a solve produced, in the shape the output handover carries it."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from pandas import DataFrame
from tz_ps_models import NetworkStatus, Parameter
from tz_ps_models.float_array import serialize_json_number
from tz_ps_models.values import MetadataValue


@dataclass(frozen=True)
class SolvedFrame:
    """One solved output as a wide frame: timesteps down and one column per component."""

    component_type: str
    attribute: str
    frame: DataFrame


@dataclass(frozen=True)
class SolvedNetwork:
    document: dict[str, Any]
    frames: tuple[SolvedFrame, ...]
    run_values: DataFrame | None = None
    """A long frame holding a column for each of ``RUN_VALUES_COLUMNS``, in any order, or
    None for a solve that computed none. A frame with no ``coordinates`` column names no
    label."""
    measures: tuple[str, ...] = ()
    """Every measure the solve computed, including one that yielded no rows."""


@dataclass(frozen=True)
class SolvedParameter:
    component_type: str
    component_name: str
    parameter: Parameter


def build_output_document(
    *,
    framework_name: str,
    metadata: Mapping[str, MetadataValue],
    timesteps: Sequence[str],
    parameters: Iterable[SolvedParameter],
) -> dict[str, Any]:
    """``parameters`` are the whole-horizon outputs alone. The warehouse discovers each
    solved series from the parquet object itself, and drops any document entry naming
    the same series."""
    return {
        "framework_name": framework_name,
        "status": NetworkStatus.SUCCEEDED.value,
        "metadata": {name: serialize_json_number(value) for name, value in metadata.items()},
        "timesteps": list(timesteps),
        "parameters": [
            {
                "component_type": solved.component_type,
                "component_name": solved.component_name,
                **solved.parameter.model_dump(mode="json"),
            }
            for solved in parameters
        ],
    }
