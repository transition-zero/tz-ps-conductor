"""Rebuild the committed PyPSA file whose snapshot weightings take the legacy form.

PyPSA once wrote one `snapshots_weightings` variable, and now writes `snapshots_objective`,
`snapshots_generators` and `snapshots_stores`; it still reads the old one into all three.
The installed PyPSA writes only the new form, so this writes a small network with it, then
swaps the three variables for one `snapshots_weightings` of 3 with xarray:

    uv run python ci_scripts/build_legacy_snapshot_weightings_fixture.py
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
import pypsa
import xarray as xr

OUTPUT = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_legacy_snapshot_weightings.nc"
)
WEIGHTING = 3.0
_SNAPSHOTS = "snapshots"
_CURRENT_WEIGHTINGS = ("objective", "generators", "stores")


def main() -> int:
    network = pypsa.Network()
    network.name = "legacy snapshot weightings"
    network.set_snapshots(pd.date_range("2030-01-01", periods=4, freq="3h"))
    network.add("Bus", "north")
    network.add("Load", "demand", bus="north", p_set=[10.0, 20.0, 30.0, 40.0])
    network.add("Generator", "gas", bus="north", p_nom=100.0, marginal_cost=50.0)

    dataset: xr.Dataset = network.export_to_netcdf()
    dataset = dataset.drop_vars([f"{_SNAPSHOTS}_{name}" for name in _CURRENT_WEIGHTINGS])
    dataset[f"{_SNAPSHOTS}_weightings"] = xr.DataArray(
        [WEIGHTING] * len(network.snapshots), dims=(_SNAPSHOTS,)
    )
    dataset.to_netcdf(OUTPUT)

    read_back = pypsa.Network(OUTPUT).snapshot_weightings
    if not (read_back == WEIGHTING).all().all():
        print(f"PyPSA reads {OUTPUT} as weightings\n{read_back}", file=sys.stderr)
        return 1
    print(f"wrote {OUTPUT} ({OUTPUT.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
