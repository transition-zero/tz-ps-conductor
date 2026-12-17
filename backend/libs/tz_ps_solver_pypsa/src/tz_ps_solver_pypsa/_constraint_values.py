"""The dual, value and slack of each cell of the custom constraints that have a row per
cell, and whether it binds, as run values. A single-row constraint keeps them in the
network metadata."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
import xarray as xr
from tz_ps_models import RUN_VALUES_COLUMNS, RunValueKind

from tz_ps_solver_pypsa._constraint_cells import NAME, SNAPSHOT
from tz_ps_solver_pypsa._custom_constraints import (
    AddedConstraint,
    calculate_binding,
    calculate_slack,
    calculate_value,
    has_duals,
    read_dual,
)

if TYPE_CHECKING:
    import pypsa

_VALUE = "value"


def build_constraint_values(
    network: pypsa.Network, added: Sequence[AddedConstraint]
) -> pd.DataFrame:
    """In ``RUN_VALUES_COLUMNS``: a row per cell the constraint holds a row for, and, where
    the cells vary over time, a total over the horizon per component. A MILP has no
    duals, so it reports no dual."""
    is_dual_kept = has_duals(network.model)
    frames: list[pd.DataFrame] = []
    for constraint in added:
        held = network.model.constraints[constraint.model_name]
        if not held.labels.ndim:
            continue
        compiled = held.lhs.solution
        frames.extend(
            _build_rows(network, constraint, kind, values)
            for kind, values in (
                (RunValueKind.BINDING, calculate_binding(compiled, held.rhs, constraint.sense)),
                (RunValueKind.VALUE, calculate_value(held, constraint)),
                (RunValueKind.SLACK, calculate_slack(compiled, held.rhs, constraint.sense)),
            )
        )
        dual = read_dual(held) if is_dual_kept else None
        if dual is not None:
            frames.append(_build_rows(network, constraint, RunValueKind.DUAL, dual))
    if not frames:
        return pd.DataFrame(columns=list(RUN_VALUES_COLUMNS))
    values = pd.concat(frames, ignore_index=True)
    for column in ("bus", "coordinates"):
        values[column] = pd.Categorical.from_codes(
            np.full(len(values), -1, dtype=np.int8), categories=pd.Index([], dtype=str)
        )
    return values[list(RUN_VALUES_COLUMNS)]


def _build_rows(
    network: pypsa.Network,
    constraint: AddedConstraint,
    kind: RunValueKind,
    values: xr.DataArray,
) -> pd.DataFrame:
    """A cell the model holds no row for, which a fixed component leaves, has none."""
    held = network.model.constraints[constraint.model_name]
    dims = [dim for dim in (NAME, SNAPSHOT) if dim in values.dims]
    kept = values.where(held.labels != -1).transpose(*dims).rename(_VALUE)
    cells = kept.to_series().dropna().reset_index()
    count = len(cells)
    names = (
        cells[NAME].astype(str).astype("category")
        if NAME in cells
        else pd.Series(pd.Categorical([None] * count, categories=[]))
    )
    timesteps = (
        pd.array(network.snapshots.get_indexer(pd.Index(cells[SNAPSHOT])), dtype="Int32")
        if SNAPSHOT in cells
        else pd.array([pd.NA] * count, dtype="Int32")
    )
    frame = pd.DataFrame(
        {
            "kind": pd.Categorical([kind.value] * count),
            "name": pd.Categorical([constraint.name] * count),
            "component_type": names.map(constraint.component_types).to_numpy(),
            "component_name": names.to_numpy(),
            "timestep_index": timesteps,
            "value": cells[_VALUE].to_numpy(dtype=np.float64),
        }
    )
    if SNAPSHOT not in cells:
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
