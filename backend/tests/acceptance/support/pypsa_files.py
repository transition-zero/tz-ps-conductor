from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

import pandas as pd
import pypsa

from tests.acceptance.drivers.interfaces import Weighting

_BUS = "electricity"
_GENERATOR = ("gas", 100.0)


def build_pypsa_network(
    snapshots: Sequence[str],
    weightings: Mapping[str, Weighting],
    generator: tuple[str, float] | None = None,
) -> pypsa.Network:
    """A weighting left out keeps PyPSA's default of 1 at every snapshot. ``generator`` is
    the name and the nominal power of the network's one generator, or None for ``gas`` at
    100."""
    network = pypsa.Network()
    network.set_snapshots(list(pd.DatetimeIndex(list(snapshots))))
    network.add("Bus", _BUS)
    network.add("Load", "demand", bus=_BUS, p_set=10.0)
    name, nominal_power = generator or _GENERATOR
    network.add("Generator", name, bus=_BUS, p_nom=nominal_power, marginal_cost=50.0)
    for name, values in weightings.items():
        network.snapshot_weightings[name] = (
            list(values) if isinstance(values, Sequence) else [values] * len(snapshots)
        )
    return network


def write_pypsa_file(
    path: Path,
    snapshots: Sequence[str],
    weightings: Mapping[str, Weighting],
    generator: tuple[str, float] | None = None,
) -> Path:
    build_pypsa_network(snapshots, weightings, generator).export_to_netcdf(path)
    return path
