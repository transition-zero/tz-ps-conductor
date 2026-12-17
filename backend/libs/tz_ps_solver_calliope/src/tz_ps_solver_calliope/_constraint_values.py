"""The dual, value and slack of each cell of the custom constraints that have a row per
cell, and whether it binds, as run values. A single-row constraint keeps them in the
network metadata."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Final

import numpy as np
import pandas as pd
from tz_ps_calliope.component_types import TECH_NODE
from tz_ps_calliope.constraints import TIMESTEPS
from tz_ps_models import RUN_VALUES_COLUMNS, NetworkModel, RunValueKind

from tz_ps_solver_calliope._solved_constraints import SolvedConstraint

if TYPE_CHECKING:
    import xarray as xr

_NODES: Final = "nodes"
_TECHS: Final = "techs"
_VALUE: Final = "value"
_COMPONENT_DIMENSIONS: Final = frozenset({_NODES, _TECHS})


def build_constraint_values(
    network: NetworkModel, solved: Sequence[SolvedConstraint], timesteps: pd.Index
) -> pd.DataFrame:
    """In ``RUN_VALUES_COLUMNS``: a row per cell, and, where the cells vary over time, a
    total over the horizon per component.

    A run value names a component and a timestep, and nothing else, so a cell that also
    has a carrier, or that is a transmission tech's at one of its ends, has no row.
    ``timesteps`` is the model's timestep coordinate, which a row's index counts along."""
    tech_nodes = {
        component.name for component in network.components if component.component_type == TECH_NODE
    }
    frames: list[pd.DataFrame] = []
    for found in solved:
        constraint = found.constraint
        if not constraint.foreach or not set(constraint.dimensions) <= _COMPONENT_DIMENSIONS:
            continue
        kinds = [
            (RunValueKind.BINDING, found.binding),
            (RunValueKind.VALUE, found.value),
            (RunValueKind.SLACK, found.slack),
        ]
        if found.dual is not None:
            kinds.append((RunValueKind.DUAL, found.dual))
        for kind, values in kinds:
            frame = _build_rows(constraint.name, kind, values, tech_nodes, timesteps)
            if not frame.empty:
                frames.append(frame)
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    rows = pd.concat(frames, ignore_index=True)
    for column in ("bus", "coordinates"):
        rows[column] = pd.Categorical.from_codes(
            np.full(len(rows), -1, dtype=np.int8), categories=pd.Index([], dtype=str)
        )
    return rows[list(RUN_VALUES_COLUMNS)]


def _build_rows(
    name: str,
    kind: RunValueKind,
    values: xr.DataArray,
    tech_nodes: set[str],
    timesteps: pd.Index,
) -> pd.DataFrame:
    cells = values.rename(_VALUE).to_series().dropna().reset_index()
    if _NODES in cells:
        components = cells[_TECHS].astype(str) + "@" + cells[_NODES].astype(str)
        cells = cells.loc[components.isin(tech_nodes)]
        components = components.loc[cells.index]
        component_types: pd.Series[str] | None = pd.Series(TECH_NODE, index=cells.index)
    else:
        components = None
        component_types = None
    count = len(cells)
    timestep_index = (
        pd.array(timesteps.get_indexer(pd.Index(cells[TIMESTEPS])), dtype="Int32")
        if TIMESTEPS in cells
        else pd.array([pd.NA] * count, dtype="Int32")
    )
    frame = pd.DataFrame(
        {
            "kind": pd.Categorical([kind.value] * count),
            "name": pd.Categorical([name] * count),
            "component_type": None if component_types is None else component_types.to_numpy(),
            "component_name": None if components is None else components.to_numpy(),
            "timestep_index": timestep_index,
            "value": cells[_VALUE].to_numpy(dtype=np.float64),
        }
    )
    if TIMESTEPS not in cells:
        return frame
    return pd.concat([_build_totals(frame), frame], ignore_index=True)


def _build_totals(frame: pd.DataFrame) -> pd.DataFrame:
    totals = (
        frame.groupby(
            ["kind", "name", "component_type", "component_name"], dropna=False, observed=True
        )[_VALUE]
        .sum()
        .reset_index()
    )
    totals["timestep_index"] = pd.array([pd.NA] * len(totals), dtype="Int32")
    return totals
