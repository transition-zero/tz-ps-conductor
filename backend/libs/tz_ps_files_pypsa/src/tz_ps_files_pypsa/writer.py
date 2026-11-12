from __future__ import annotations

import re
from collections.abc import Hashable, Mapping
from pathlib import Path

import pandas as pd
import pypsa
from tz_ps_models import OBJECTIVE, OBJECTIVE_CONSTANT, NetworkModel
from tz_ps_models.values import MetadataValue

from tz_ps_files_pypsa.pypsa_network import build_pypsa_network_with_snapshots

# No zone, because pypsa refuses a snapshot that holds one, and a time, because an import
# reads a date back as a date and time, which Composer counts as another timestep.
_DATE_AND_TIME = re.compile(r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?")

# pypsa's own import sets these private attributes, because the properties have no setter.
_PYPSA_ATTRIBUTE_BY_KEY = {OBJECTIVE: "_objective", OBJECTIVE_CONSTANT: "_objective_constant"}


def write_pypsa_netcdf(model: NetworkModel, path: Path) -> None:
    network = build_pypsa_network_with_snapshots(model, _build_snapshots(model.timesteps))
    _set_objective(network, model.metadata)
    network.export_to_netcdf(path)


def _build_snapshots(timesteps: tuple[str, ...]) -> list[Hashable]:
    text: list[Hashable] = list(timesteps)
    if not all(_DATE_AND_TIME.fullmatch(timestep) for timestep in timesteps):
        return text
    try:
        dates = pd.to_datetime(timesteps, format="ISO8601")
    except ValueError:
        return text
    # Two texts, such as `2024-01-01T00:00` and `2024-01-01 00:00`, can name one date.
    return list(dates) if dates.is_unique else text


def _set_objective(network: pypsa.Network, metadata: Mapping[str, MetadataValue]) -> None:
    for key, attribute in _PYPSA_ATTRIBUTE_BY_KEY.items():
        if key in metadata:
            setattr(network, attribute, metadata[key])
