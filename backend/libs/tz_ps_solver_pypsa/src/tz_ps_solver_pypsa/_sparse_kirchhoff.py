"""PyPSA writes each Kirchhoff voltage law row as ``flow @ C`` over the dense cycle matrix,
so a row stores one term for every branch in the network: 3,137 on a GB transmission
network whose cycles hold at most 22. This writes the same rows from each cycle's own
branches.

Importing this module replaces PyPSA's builder, process-wide, with one that builds
PyPSA's way unless ``SPARSE_KIRCHHOFF`` is set in the caller's context.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

import numpy as np
import pypsa.optimization.optimize as pypsa_optimize
from linopy import LinearExpression
from pypsa.optimization.constraints import (
    _optimised_phase_shifts,
    define_kirchhoff_voltage_constraints,
)
from xarray import Dataset

if TYPE_CHECKING:
    import pandas as pd
    import pypsa

SPARSE_KIRCHHOFF: ContextVar[bool] = ContextVar("sparse_kirchhoff", default=False)

_DEGREES_TO_RADIANS = np.pi / 180.0
# PyPSA scales the impedances by this to condition the rows; the rows must match PyPSA's.
_IMPEDANCE_SCALE = 1e5

_pypsa_builder = define_kirchhoff_voltage_constraints


def add_kirchhoff_voltage_constraints(
    n: pypsa.Network, sns: pd.Index, cycle_basis_method: str = "bfs-refined"
) -> None:
    """Takes PyPSA's parameter names, which it replaces."""
    network, snapshots = n, sns
    model = network.model
    if (
        not SPARSE_KIRCHHOFF.get()
        or network._multi_invest
        or network.has_scenarios
        or _optimised_phase_shifts(model).size
    ):
        _pypsa_builder(n, sns, cycle_basis_method)
        return
    network.calculate_dependent_values()
    model_snapshots = network.optimize._window.subset(snapshots).model_index
    weighted = network.cycle_matrix(apply_weights=True, cycle_basis_method=cycle_basis_method)
    if weighted.empty:
        return
    labels = _read_flow_labels(network, weighted.index, model_snapshots)
    weights = np.where(labels[:, :1] == -1, 0.0, weighted.to_numpy())

    branch, cycle = np.nonzero(weights)
    order = np.lexsort((branch, cycle))
    branch, cycle = branch[order], cycle[order]
    counts = np.bincount(cycle, minlength=weighted.shape[1])
    position = np.arange(len(cycle)) - np.repeat(np.cumsum(counts) - counts, counts)

    shape = (len(model_snapshots), weighted.shape[1], int(counts.max()))
    variables = np.full(shape, -1, dtype=np.int64)
    coefficients = np.full(shape, np.nan)
    variables[:, cycle, position] = labels[branch].T
    coefficients[:, cycle, position] = weights[branch, cycle] * _IMPEDANCE_SCALE

    dimensions = ("snapshot", "cycle", "_term")
    data = Dataset(
        {
            "coeffs": (dimensions, coefficients),
            "vars": (dimensions, variables),
            "const": (
                dimensions[:2],
                _calculate_phase_shifts(network, model_snapshots, cycle_basis_method),
            ),
        },
        coords={"snapshot": model_snapshots, "cycle": weighted.columns},
    )
    rows = LinearExpression(data, model) == 0
    model.add_constraints(rows, name="Kirchhoff-Voltage-Law", mask=rows.rhs.notnull())


def _read_flow_labels(network: pypsa.Network, branches: pd.Index, snapshots: pd.Index) -> Any:
    """The flow variable's label for each branch and snapshot, -1 for a branch out of
    service."""
    types = branches.get_level_values("type")
    names = branches.get_level_values("name")
    labels = np.full((len(branches), len(snapshots)), -1, dtype=np.int64)
    for component in types.unique():
        rows = np.flatnonzero(types == component)
        active = names[rows].isin(network.c[component].active_assets)
        flow = network.model[f"{component}-s"].labels.sel(
            snapshot=snapshots, name=names[rows][active]
        )
        labels[rows[active]] = flow.transpose("name", "snapshot").values
    return labels


def _calculate_phase_shifts(
    network: pypsa.Network, snapshots: pd.Index, cycle_basis_method: str
) -> Any:
    plain = network.cycle_matrix(apply_weights=False, cycle_basis_method=cycle_basis_method)
    if "Transformer" not in plain.index.unique("type"):
        return np.zeros((len(snapshots), plain.shape[1]))
    transformers = plain.loc["Transformer"]
    names = transformers.index.intersection(network.c.Transformer.active_assets)
    shifts = (
        network.c.Transformer.da["phase_shift"]
        .sel(name=names, snapshot=snapshots)
        .transpose("snapshot", "name")
        .values
    )
    return shifts @ transformers.loc[names].to_numpy() * _DEGREES_TO_RADIANS * _IMPEDANCE_SCALE


# PyPSA's optimize module imported the builder by name, so that name is the one it calls.
pypsa_optimize.define_kirchhoff_voltage_constraints = add_kirchhoff_voltage_constraints  # type: ignore[attr-defined]
