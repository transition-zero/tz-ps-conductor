"""The long table a run's values are handed over and stored as: the measures a solve
computed and, later, the per-cell duals of its constraints."""

from __future__ import annotations

from enum import StrEnum
from typing import NamedTuple

RUN_VALUES_COLUMNS = (
    "kind",
    "name",
    "component_type",
    "component_name",
    "timestep_index",
    "value",
)
"""One row per single number, in this column order, as ``SERIES_COLUMNS`` is.

``timestep_index`` is NULL on the row holding a value's total over the horizon, and a
value that does not vary over time has that row alone. ``component_type`` and
``component_name`` are NULL on a value that belongs to no component.
"""


class RunValueKind(StrEnum):
    MEASURE = "measure"
    DUAL = "dual"


class RunValueName(NamedTuple):
    """One value a run holds, whatever its components and timesteps."""

    kind: RunValueKind
    name: str
