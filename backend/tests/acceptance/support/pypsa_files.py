from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

import pandas as pd
import pypsa

from tests.acceptance.drivers.interfaces import Weighting

_BUS = "electricity"


def build_pypsa_network(
    snapshots: Sequence[str], weightings: Mapping[str, Weighting]
) -> pypsa.Network:
    """A weighting left out keeps PyPSA's default of 1 at every snapshot."""
    network = pypsa.Network()
    network.set_snapshots(list(pd.DatetimeIndex(list(snapshots))))
    network.add("Bus", _BUS)
    network.add("Load", "demand", bus=_BUS, p_set=10.0)
    network.add("Generator", "gas", bus=_BUS, p_nom=100.0, marginal_cost=50.0)
    for name, values in weightings.items():
        network.snapshot_weightings[name] = (
            list(values) if isinstance(values, Sequence) else [values] * len(snapshots)
        )
    return network


def write_pypsa_file(
    path: Path, snapshots: Sequence[str], weightings: Mapping[str, Weighting]
) -> Path:
    build_pypsa_network(snapshots, weightings).export_to_netcdf(path)
    return path
