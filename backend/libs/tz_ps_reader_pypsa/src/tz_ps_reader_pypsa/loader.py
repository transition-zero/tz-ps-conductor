from __future__ import annotations

from pathlib import Path

import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_pypsa.registry import load_registry_document
from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

from tz_ps_reader_pypsa._opening import open_dataset
from tz_ps_reader_pypsa._projection import ReadNetwork, build_network

_PYPSA_VERSION_ATTRIBUTE = "network_pypsa_version"


def load_pypsa_network(path: Path | str) -> ReadNetwork:
    with open_dataset(path) as dataset:
        network = build_network(dataset, load_registry_document())
        _validate_the_read_is_not_empty(dataset, network)
        return network


def _validate_the_read_is_not_empty(dataset: xr.Dataset, network: ReadNetwork) -> None:
    if _holds_anything(network) or _PYPSA_VERSION_ATTRIBUTE in dataset.attrs:
        return
    raise NetworkLoadError(LoadFailureReason.LOAD_FAILED, "not_pypsa")


def _holds_anything(network: ReadNetwork) -> bool:
    return any(
        not group.empty
        for group in network.components
        if group.name not in STANDARD_TYPE_COMPONENTS
    )
