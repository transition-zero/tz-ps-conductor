from __future__ import annotations

import json
from collections.abc import Mapping
from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.run_result import PF_NOT_CONVERGED
from tz_ps_models.types import StorableText
from tz_ps_models.values import MetadataValue

_NAMED_TIMESTEPS = 10
"""Past this many, the detail names the first and counts the rest; the metadata keeps every
label."""


class RunWarningType(StrEnum):
    """Spelled as a problem slug, so a client matches one word."""

    PF_NOT_CONVERGED = "pf-not-converged"


class RunWarning(BaseModel):
    """Something a run that succeeded reports about its results."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    type: RunWarningType
    detail: StorableText


def build_run_warnings(metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
    """The warnings the solved version's metadata holds. A ``PF_NOT_CONVERGED`` that is not
    a JSON array of labels is read as none, as ``RunMeasurements`` reads a value it cannot
    use."""
    labels = _parse_labels(metadata.get(PF_NOT_CONVERGED))
    if not labels:
        return ()
    return (
        RunWarning(
            type=RunWarningType.PF_NOT_CONVERGED, detail=_build_not_converged_detail(labels)
        ),
    )


def _parse_labels(stored: MetadataValue | None) -> list[object]:
    if not isinstance(stored, str):
        return []
    try:
        labels = json.loads(stored)
    except json.JSONDecodeError:
        return []
    return labels if isinstance(labels, list) else []


def _build_not_converged_detail(labels: list[object]) -> str:
    count = len(labels)
    named = ", ".join(str(label) for label in labels[:_NAMED_TIMESTEPS])
    rest = count - _NAMED_TIMESTEPS
    listed = f"{named}, and {rest} more" if rest > 0 else named
    noun = "timestep" if count == 1 else "timesteps"
    return f"The power flow did not converge at {count} {noun}: {listed}."
