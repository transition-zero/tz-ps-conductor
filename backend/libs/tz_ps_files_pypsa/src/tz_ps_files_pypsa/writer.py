from __future__ import annotations

from collections.abc import Hashable, Mapping
from pathlib import Path

import numpy as np
import pandas as pd
import pypsa
import xarray as xr
from tz_ps_models import OBJECTIVE, OBJECTIVE_CONSTANT, LocatedMessage, NetworkModel
from tz_ps_models.parameter import ValueKind
from tz_ps_models.values import MetadataValue, normalise_timestep
from tz_ps_ports import UnwritableNetworkError
from tz_ps_pypsa.stochastic_scenarios import find_stochastic_scenarios

from tz_ps_files_pypsa.pypsa_network import build_pypsa_network_with_snapshots

# pypsa's own import sets these private attributes, because the properties have no setter.
_PYPSA_ATTRIBUTE_BY_KEY = {OBJECTIVE: "_objective", OBJECTIVE_CONSTANT: "_objective_constant"}

_NO_COMPRESSION: dict[str, object] = {}
"""An empty mapping, not ``None``: ``None`` is what pypsa replaces with zlib level 4,
although its docstring says that ``None`` disables compression."""


_CURVE_WITH_SCENARIOS = "curve-with-stochastic-scenarios"
_SCENARIO = "scenario"
_SNAPSHOTS = "snapshots"


def write_pypsa_netcdf(model: NetworkModel, path: Path) -> None:
    """Raises UnwritableNetworkError for a network that holds a curve and stochastic
    scenarios, which pypsa refuses to hold together."""
    _validate_no_curve_with_scenarios(model)
    network = build_pypsa_network_with_snapshots(model, _build_snapshots(model.timesteps))
    _set_objective(network, model.metadata)
    if not network.has_scenarios:
        network.export_to_netcdf(path, compression=_NO_COMPRESSION)
        return
    dataset = network.export_to_netcdf(None, compression=_NO_COMPRESSION)
    dataset = _build_dataset_with_every_series(dataset, network)
    # As pypsa writes its own dataset: a string column is not writable with the option on.
    with pd.option_context("future.infer_string", False):
        dataset.to_netcdf(path)


def _build_dataset_with_every_series(dataset: xr.Dataset, network: pypsa.Network) -> xr.Dataset:
    """pypsa leaves out each column of a series that equals the attribute's default, and
    reads a column it left out from the component's constant, or with no value where
    another scenario of the component kept one. Each series the network holds is written
    here whole, in pypsa's own layout, so the file reads back as the network."""
    for components in network.components:
        for attribute, frame in components.dynamic.items():
            if frame.empty or not isinstance(frame.columns, pd.MultiIndex):
                continue
            name = f"{components.list_name}_t_{attribute}"
            scenarios = np.sort(frame.columns.get_level_values(0).unique().to_numpy())
            names = np.sort(frame.columns.get_level_values(1).unique().to_numpy())
            grid = pd.MultiIndex.from_product([scenarios, names])
            # Assigned over the names pypsa kept, the array would be cut to them.
            dataset = dataset.drop_vars([name, f"{name}_i"], errors="ignore")
            dataset[name] = xr.DataArray(
                frame.reindex(columns=grid).to_numpy().reshape(len(frame.index), *grid.levshape),
                dims=[_SNAPSHOTS, _SCENARIO, f"{name}_i"],
                coords={
                    _SNAPSHOTS: dataset.coords[_SNAPSHOTS],
                    _SCENARIO: scenarios,
                    f"{name}_i": names,
                },
            )
    return dataset


def _validate_no_curve_with_scenarios(model: NetworkModel) -> None:
    if find_stochastic_scenarios(model) is None:
        return
    problems = [
        LocatedMessage(
            type=_CURVE_WITH_SCENARIOS,
            component_type=component.component_type,
            name=component.name,
            attribute=parameter.attribute,
            message=(
                "The value is a piecewise curve, and PyPSA takes no curve on a network with "
                "stochastic scenarios. Replace the curve with a number or a series, or "
                "remove the stochastic scenarios, then export the network again."
            ),
        )
        for component in model.components
        for parameter in component.parameters
        if parameter.value_kind is ValueKind.CURVE
    ]
    if problems:
        raise UnwritableNetworkError(problems)


def _build_snapshots(timesteps: tuple[str, ...]) -> list[Hashable]:
    text: list[Hashable] = list(timesteps)
    try:
        dates = pd.to_datetime(timesteps, format="ISO8601")
    except ValueError:
        return text
    # An import names a date as normalise_timestep does, and pypsa refuses a zone.
    if dates.tz is not None or tuple(map(normalise_timestep, dates)) != timesteps:
        return text
    return list(dates)


def _set_objective(network: pypsa.Network, metadata: Mapping[str, MetadataValue]) -> None:
    for key, attribute in _PYPSA_ATTRIBUTE_BY_KEY.items():
        if key in metadata:
            setattr(network, attribute, metadata[key])
