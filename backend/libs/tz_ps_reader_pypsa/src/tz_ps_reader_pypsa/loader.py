"""A NetCDF path read into the shape the framework's importer consumes.

Reads the file's own variables rather than handing the path to the framework. The
framework builds its components from the definitions the installed version knows, so a
component group written by a newer version is dropped before any of our code sees it,
and the fidelity check cannot report what never arrived.
"""

from __future__ import annotations

from pathlib import Path

import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_pypsa.registry import document
from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

from tz_ps_reader_pypsa._opening import open_dataset
from tz_ps_reader_pypsa._projection import Network, project

_PYPSA_VERSION_ATTRIBUTE = "network_pypsa_version"


def load_pypsa_network(path: Path | str) -> Network:
    """Read a NetCDF file into a network-shaped object.

    Satisfies the ``FileLoader`` contract: every failure is a ``NetworkLoadError``
    carrying a ``LoadFailureReason``, with the originating exception as its cause.
    """
    with open_dataset(path) as dataset:
        network = project(dataset, document())
        _refuse_a_silently_empty_read(dataset, network)
        return network


def _refuse_a_silently_empty_read(dataset: xr.Dataset, network: Network) -> None:
    # Another framework's NetCDF file opens without complaint and yields nothing, so
    # without this a caller pointing at one gets an empty model and no signal. Only the
    # pairing is refused: a file holding components is fine whatever it claims, and an
    # empty one that does claim to be ours is legitimate.
    if _holds_anything(network) or _PYPSA_VERSION_ATTRIBUTE in dataset.attrs:
        return
    raise NetworkLoadError(LoadFailureReason.LOAD_FAILED, "not_pypsa")


def _holds_anything(network: Network) -> bool:
    # The framework ships these two populated in every network it builds, so their
    # presence says nothing about what a file actually holds.
    return any(
        not group.empty
        for group in network.components
        if group.name not in STANDARD_TYPE_COMPONENTS
    )
