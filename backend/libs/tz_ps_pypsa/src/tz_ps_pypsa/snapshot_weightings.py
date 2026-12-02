from __future__ import annotations

import logging
from typing import Any

import pandas as pd
from tz_ps_models import NetworkFileWarning, NetworkModel
from tz_ps_models.snapshot_weightings import (
    WeightingProblem,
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
    # A model without timesteps keeps PyPSA's row for the default "now" snapshot, and every
    # weighting in that row would read as left out.
    if not base_model.timesteps:
        return
    kept: dict[str, list[float]] = {}
    for name, position in _build_column_positions(frame.columns).items():
        values = frame.iloc[:, position].tolist()
        problems = list_snapshot_weighting_problems(
            {name: values},
            framework_name=FRAMEWORK_NAME,
            declared=SNAPSHOT_WEIGHTING_NAMES,
            snapshot_count=len(base_model.timesteps),
        )
        if problems:
            _log_weighting_left_out(name, _build_problems_text(problems, name))
            continue
        kept[name] = [float(value) for value in values]
    base_model.snapshot_weightings = normalise_snapshot_weightings(kept)


def _build_column_positions(labels: pd.Index) -> dict[str, int]:
    """The column kept for each name: a label that is the name as a string, else the first.
    A `pypsa.Network` built in Python can hold two columns of one name."""
    positions: dict[str, int] = {}
    for position, label in enumerate(labels):
        name = str(label)
        held = positions.get(name)
        if held is None:
            positions[name] = position
            continue
        _log_duplicate_left_out(name)
        if isinstance(label, str) and not isinstance(labels[held], str):
            positions[name] = position
    return positions


def _log_duplicate_left_out(name: str) -> None:
    logger.warning(
        "Another column has this name, so this snapshot weighting is left out.",
        extra=NetworkFileWarning.build_log_extra(_LOCATION, name, value_left_out=True),
    )


def _build_problems_text(problems: list[WeightingProblem], name: str) -> str:
    first, *rest = problems
    text = f"{first.message}{_build_where(first.location, name)}"
    if rest:
        noun = "problem" if len(rest) == 1 else "problems"
        text += f", and {len(rest)} more {noun}"
    return text


def _build_where(location: str, name: str) -> str:
    """Which snapshot a problem sits at. A ``WeightingProblem`` locates itself as
    ``name[index]``, and the warning's own location carries the name already."""
    position = location.removeprefix(name)
    return f" at snapshot {position[1:-1]}" if position.startswith("[") else ""


def _log_weighting_left_out(name: str, reason: str) -> None:
    logger.warning(
        "This snapshot weighting is left out, so it is 1 at every snapshot: %s.",
        reason,
        extra=NetworkFileWarning.build_log_extra(_LOCATION, name, value_left_out=True),
    )
