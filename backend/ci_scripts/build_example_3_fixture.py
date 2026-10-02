"""Rebuild the committed fixtures for PyPSA's example-3: a NetCDF network and a solar CSV.

The model is PyPSA's Quickstart 3 (Investments & Storage): a data centre in Seville over
a year of hourly snapshots, with solar and battery capacity to be chosen. It stands in
for a network somebody else built and handed over as a file.

Run by hand, not in CI:

    uv run python ci_scripts/build_example_3_fixture.py

Committing the result rather than writing it each run keeps a year of snapshots out of
every CI job, and keeps the example reading a file rather than demonstrating how to
build one.

The published example fetches an hourly solar series over the network. This generates one
instead - a daily sun-up curve under a seasonal envelope - so the fixture is reproducible
offline and does not depend on a third party staying up. The structure and the annualised
costs are example-3's own.

The network's model is reproducible; its bytes are not. NetCDF records when it was
written, so a re-run produces a different file holding the same network. Run this when
the model has to change, not to check it still works, or the diff is 130 KB of nothing.
The solar CSV is reproducible byte for byte.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pypsa
from pypsa.costs import annuity

FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures"
OUTPUT = FIXTURES / "example_3.nc"
SOLAR_OUTPUT = FIXTURES / "example_3_solar.csv"

HOURS = 8760
YEAR = "2011"


def solar_profile(hours: pd.DatetimeIndex) -> np.ndarray:
    """A capacity factor per hour: zero overnight, peaking at midday, higher in summer."""
    daylight = np.clip(np.sin((hours.hour.to_numpy() - 6) / 12 * np.pi), 0, None)
    seasonal = 0.7 + 0.3 * np.cos((hours.dayofyear.to_numpy() - 172) / 365 * 2 * np.pi)
    return np.round(daylight * seasonal, 4)


def build() -> pypsa.Network:
    hours = pd.date_range(f"{YEAR}-01-01", periods=HOURS, freq="h")

    # example-3's own costs: solar 400 EUR/kW over 25 years at 5%, the battery split
    # between a 170 EUR/kW inverter and 150 EUR/kWh of storage, four hours of energy
    # per unit of power.
    cc_solar = float(annuity(0.05, 25) * 400_000)
    cc_inverter = float(annuity(0.05, 25) * 170_000)
    cc_storage = float(annuity(0.05, 25) * 150_000)

    network = pypsa.Network(name="seville")
    network.set_snapshots(hours)
    network.add("Bus", "seville")
    network.add("Load", "demand", bus="seville", p_set=100.0)
    network.add("Generator", "grid", bus="seville", p_nom=100.0, marginal_cost=120.0)
    network.add("Generator", "solar", bus="seville", p_nom_extendable=True, capital_cost=cc_solar)
    network.add(
        "StorageUnit",
        "battery",
        bus="seville",
        p_nom_extendable=True,
        max_hours=4.0,
        capital_cost=cc_inverter + 4 * cc_storage,
    )
    network.generators_t.p_max_pu["solar"] = solar_profile(hours)
    return network


def write_solar_series() -> None:
    hours = pd.date_range(f"{YEAR}-01-01", periods=HOURS, freq="h")
    series = pd.Series(solar_profile(hours), index=hours, name="solar")
    series.index.name = "snapshot"
    series.to_csv(SOLAR_OUTPUT)


def main() -> int:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    build().export_to_netcdf(str(OUTPUT))
    write_solar_series()
    print(f"wrote {OUTPUT} with pypsa=={pypsa.__version__} ({OUTPUT.stat().st_size} bytes)")
    print(f"wrote {SOLAR_OUTPUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
