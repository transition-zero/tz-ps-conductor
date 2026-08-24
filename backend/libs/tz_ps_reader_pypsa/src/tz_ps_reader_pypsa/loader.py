"""A NetCDF path read into the shape the framework's importer consumes.

Reads the file's own variables rather than handing the path to the framework. The
framework builds its components from the definitions the installed version knows, so a
component group written by a newer version is dropped before any of our code sees it,
and the fidelity check cannot report what never arrived. What is in the file is what
gets read here.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import xarray as xr
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_pypsa.registry import document
from tz_ps_pypsa.statics import STANDARD_TYPE_COMPONENTS

from tz_ps_reader_pypsa._opening import open_dataset
from tz_ps_reader_pypsa._projection import project

_PYPSA_VERSION_ATTRIBUTE = "network_pypsa_version"


def load_pypsa_network(path: Path | str) -> SimpleNamespace:
    """Read a NetCDF file into a network-shaped object.

    Raises ``NetworkLoadError`` for anything that cannot be read, carrying the
    originating exception as its cause, except under ``NOT_A_FILE``, which is refused
    before anything is opened.
    """
    with open_dataset(path) as dataset:
        network = project(dataset, document())
        _refuse_a_silently_empty_read(dataset, network)
        return network


def _refuse_a_silently_empty_read(dataset: xr.Dataset, network: SimpleNamespace) -> None:
    """Refuse an empty read of a file that never claimed to be this framework's.

    A NetCDF file this reader has never seen opens without complaint and yields
    nothing, so a caller pointing at another framework's file would get an empty model
    and no signal. A file holding components causes no such harm whatever it claims,
    and an empty one that does claim to be ours is legitimate, so neither is refused.
    """
    if _holds_anything(network) or _PYPSA_VERSION_ATTRIBUTE in dataset.attrs:
        return
    raise NetworkLoadError(LoadFailureReason.PYPSA_LOAD_FAILED, "not_pypsa")


def _holds_anything(network: SimpleNamespace) -> bool:
    # The framework ships these two populated in every network it builds, so their
    # presence says nothing about what a file actually holds.
    return any(
        not group.empty
        for group in network.components
        if group.name not in STANDARD_TYPE_COMPONENTS
    )
