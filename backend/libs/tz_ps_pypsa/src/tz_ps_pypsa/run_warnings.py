from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Final

from tz_ps_models import RunWarning
from tz_ps_models.values import MetadataValue

PF_NOT_CONVERGED: Final = "pf_not_converged"
"""A power flow's timesteps that did not converge in every sub-network, as a JSON array of
their labels, empty when every one converged. Metadata holds only scalars, and a label may
hold a comma."""

PF_MAX_ERROR: Final = "pf_max_error"
"""The largest error of a sub-network at a timestep where that sub-network converged,
absent when that error is not a finite number."""

NOT_CONVERGED_TYPE: Final = "pf-not-converged"

STOCHASTIC_SHADOW_PRICES_NOT_REPORTED: Final = "stochastic_shadow_prices_not_reported"
"""Why a solve of a network with stochastic scenarios reports the bus prices alone."""

SHADOW_PRICES_NOT_REPORTED_TYPE: Final = "stochastic-shadow-prices-not-reported"

_NAMED_TIMESTEPS = 10
"""Past this many, the detail names the first and counts the rest; the metadata keeps every
label."""


def build_run_warnings(metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
    """A ``PF_NOT_CONVERGED`` that is not a JSON array of labels is read as none, as
    ``RunMeasurements`` reads a value it cannot use."""
    warnings: list[RunWarning] = []
    labels = _parse_labels(metadata.get(PF_NOT_CONVERGED))
    if labels:
        warnings.append(
            RunWarning(type=NOT_CONVERGED_TYPE, detail=_build_not_converged_detail(labels))
        )
    reason = metadata.get(STOCHASTIC_SHADOW_PRICES_NOT_REPORTED)
    if isinstance(reason, str):
        warnings.append(RunWarning(type=SHADOW_PRICES_NOT_REPORTED_TYPE, detail=reason))
    return tuple(warnings)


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
