"""Rebuild the committed fixtures for PyPSA's sector-coupling-single-node example.

The model starts from a one-node capacity expansion, then adds hydrogen, heat, gas and
electric vehicles. PyPSA's notebook downloads a base network, four load and availability
series and a weather file. We have no licence to redistribute the network or the series,
and the weather is for non-commercial use only, so this writes values of our own in the
same shape (`synthetic_inputs.py`):

- `network_cem.nc`: one bus with a load, wind, offshore wind, solar, OCGT, a battery and
  an underground hydrogen store, a CO2 limit of zero, and 4-hourly snapshots for 2015
  weighted 4. Its name is empty, as upstream's is: the notebook shows that the conductor
  refuses a network without a name.
- `heat_load.csv`, `electric_vehicle_profile.csv`, `electric_vehicle_availability.csv`:
  series at the network's snapshots.
- `dsm_profile.csv`: the minimum state of charge of the vehicle batteries, at the hours
  two before each snapshot, because the example shifts it by two hours.
- `temperature.csv`: the air temperature at the network's snapshots. The heat load
  follows it.

Run by hand, not in CI:

    uv run python ci_scripts/build_sector_coupling_single_node_fixture.py

The CSV files are the same byte for byte on each run. NetCDF records when it was
written, so the network's bytes change on each run and its content does not.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pypsa
from synthetic_inputs import load, solar, temperature, wind

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "sector_coupling_single_node"
)
RESOLUTION = 4  # hours


def build_network(times: pd.DatetimeIndex) -> pypsa.Network:
    network = pypsa.Network(name="")
    network.set_snapshots(times)
    network.snapshot_weightings.loc[:, :] = RESOLUTION
    for carrier, co2 in (
        ("onwind", 0.0),
        ("offwind", 0.0),
        ("solar", 0.0),
        ("OCGT", 0.2),
        ("hydrogen storage underground", 0.0),
        ("battery storage", 0.0),
    ):
        network.add("Carrier", carrier, co2_emissions=co2)
    network.add("Bus", "electricity")
    network.add(
        "Load", "demand", bus="electricity", p_set=load(times, seed=41, mean=55_000).round(1)
    )

    # name: capital cost in EUR/MW a year, marginal cost in EUR/MWh, efficiency
    generators = {
        "OCGT": (45_000, 60.0, 0.4),
        "onwind": (110_000, 1.5, 1.0),
        "offwind": (180_000, 0.02, 1.0),
        "solar": (55_000, 0.01, 1.0),
    }
    profiles = {
        "onwind": wind(times, seed=42),
        "offwind": wind(times, seed=43, level=0.8),
        "solar": solar(times, seed=44),
    }
    for name, (capital_cost, marginal_cost, efficiency) in generators.items():
        network.add(
            "Generator",
            name,
            bus="electricity",
            carrier=name,
            p_nom_extendable=True,
            capital_cost=capital_cost,
            marginal_cost=marginal_cost,
            efficiency=efficiency,
            p_max_pu=profiles.get(name, 1.0),
        )

    # name: capital cost in EUR/MW a year, hours at full power, store and dispatch efficiency
    storage_units = {
        "battery storage": (100_000, 6.0, 0.95, 0.95),
        "hydrogen storage underground": (400_000, 168.0, 0.65, 0.5),
    }
    for name, (capital_cost, max_hours, store, dispatch) in storage_units.items():
        network.add(
            "StorageUnit",
            name,
            bus="electricity",
            carrier=name,
            p_nom_extendable=True,
            capital_cost=capital_cost,
            max_hours=max_hours,
            efficiency_store=store,
            efficiency_dispatch=dispatch,
            cyclic_state_of_charge=True,
        )

    network.add(
        "GlobalConstraint",
        "CO2Limit",
        type="primary_energy",
        carrier_attribute="co2_emissions",
        sense="<=",
        constant=0.0,
    )
    return network


def write_series(name: str, values: np.ndarray, index: pd.DatetimeIndex) -> None:
    pd.Series(values, index=pd.Index(index, name="snapshot"), name="0").to_csv(OUTPUT_DIR / name)


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    times = pd.date_range("2015-01-01", "2015-12-31 23:00", freq=f"{RESOLUTION}h")

    build_network(times).export_to_netcdf(
        str(OUTPUT_DIR / "network_cem.nc"), compression={"zlib": True, "complevel": 9}
    )

    air = temperature(times, seed=45).round(3)
    # A fixed width, because tests/test_python_versions.py reads a temperature that prints as
    # an old Python version number as a reference to that version.
    pd.Series(air, index=pd.Index(times, name="time"), name="temperature").to_csv(
        OUTPUT_DIR / "temperature.csv", float_format="%.3f"
    )

    hours = times.hour.to_numpy()
    hot_water = 15_000 * (1 + 0.3 * np.cos((hours - 8) / 24 * 2 * np.pi))
    space_heat = 7_000 * np.clip(16 - air, 0, None)
    write_series("heat_load.csv", (hot_water + space_heat).round(1), times)

    driving = 3_000 + 12_000 * (
        np.exp(-(((hours - 8) / 2.5) ** 2)) + np.exp(-(((hours - 17) / 3) ** 2))
    )
    write_series("electric_vehicle_profile.csv", (driving * 1.4).round(1), times)
    parked = 0.95 - 0.3 * np.exp(-(((hours - 12) / 5) ** 2))
    write_series("electric_vehicle_availability.csv", parked.round(4), times)

    # Half the vehicle batteries must be full by the morning snapshot, two hours after 06:00.
    dsm_times = times - pd.Timedelta(hours=2) + pd.Timedelta(hours=RESOLUTION)
    dsm = np.where(dsm_times.hour == 6, 0.5, 0.0)
    write_series("dsm_profile.csv", dsm, dsm_times)

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
