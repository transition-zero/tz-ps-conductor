from __future__ import annotations

from pathlib import Path

import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_pypsa.registry import load_registry_document
from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

from tz_ps_reader_pypsa._opening import open_dataset
from tz_ps_reader_pypsa._projection import Network, project

_PYPSA_VERSION_ATTRIBUTE = "network_pypsa_version"


def load_pypsa_network(path: Path | str) -> Network:
    with open_dataset(path) as dataset:
        network = project(dataset, load_registry_document())
        _refuse_a_silently_empty_read(dataset, network)
        return network


def _refuse_a_silently_empty_read(dataset: xr.Dataset, network: Network) -> None:
    if _holds_anything(network) or _PYPSA_VERSION_ATTRIBUTE in dataset.attrs:
        return
    raise NetworkLoadError(LoadFailureReason.LOAD_FAILED, "not_pypsa")


def _holds_anything(network: Network) -> bool:
    return any(
        not group.empty
        for group in network.components
        if group.name not in STANDARD_TYPE_COMPONENTS
    )
