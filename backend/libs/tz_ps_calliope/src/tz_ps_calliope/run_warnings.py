from __future__ import annotations

from collections.abc import Mapping
from typing import Final

from tz_ps_models import RunWarning
from tz_ps_models.values import MetadataValue

CAPACITIES_NOT_FIXED: Final = "capacities_not_fixed"
"""Why a plan that ticked ``fix_optimal_capacities`` fixed none, as a sentence. The plan
keeps its results, and its version holds no bound of the fix."""

CAPACITIES_NOT_FIXED_TYPE: Final = "capacities-not-fixed"


def build_run_warnings(metadata: Mapping[str, MetadataValue]) -> tuple[RunWarning, ...]:
    reason = metadata.get(CAPACITIES_NOT_FIXED)
    if not isinstance(reason, str) or not reason:
        return ()
    return (
        RunWarning(type=CAPACITIES_NOT_FIXED_TYPE, detail=f"Capacities were not fixed: {reason}."),
    )
