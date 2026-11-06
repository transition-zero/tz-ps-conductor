from __future__ import annotations

import logging
from typing import Any

import numpy as np
import pandas as pd
from tz_ps_models import NetworkFileWarning, NetworkModel
from tz_ps_models.snapshot_weightings import (
    list_snapshot_weighting_problems,
    normalise_snapshot_weightings,
)

from tz_ps_pypsa._constants import FRAMEWORK_NAME, SNAPSHOT_WEIGHTING_NAMES

logger = logging.getLogger(__name__)

_LOCATION = "snapshot_weightings"


def import_snapshot_weightings(base_model: NetworkModel, pypsa_network: Any) -> None:
    """Sets each weighting ``pypsa_network.snapshot_weightings`` holds, after the timesteps,
    because a weighting is checked against their count. A weighting the framework refuses
    is left out, and so is 1 at every snapshot.

    Checks against PyPSA's own names rather than through ``set_snapshot_weightings``,
    which reads them from the registry, because an import through an unregistered
    framework instance must still keep the weightings."""
    frame = getattr(pypsa_network, "snapshot_weightings", None)
    if not isinstance(frame, pd.DataFrame) or frame.empty:
        return
    kept: dict[str, list[float]] = {}
    for name in frame.columns:
        values = np.asarray(frame[name], dtype=float).tolist()
        problems = list_snapshot_weighting_problems(
            {str(name): values},
            framework_name=FRAMEWORK_NAME,
            declared=SNAPSHOT_WEIGHTING_NAMES,
            snapshot_count=len(base_model.timesteps),
        )
        if problems:
            _log_weighting_left_out(str(name), problems[0].message)
            continue
        kept[str(name)] = values
    base_model.snapshot_weightings = normalise_snapshot_weightings(kept)


def _log_weighting_left_out(name: str, reason: str) -> None:
    logger.warning(
        "The snapshot weighting `%s` is left out, so it is 1 at every snapshot: %s.",
        name,
        reason,
        extra=NetworkFileWarning.build_log_extra(_LOCATION, name, value_left_out=True),
    )
