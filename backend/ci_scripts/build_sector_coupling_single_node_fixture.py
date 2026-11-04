"""Rebuild the committed fixtures for PyPSA's sector-coupling-single-node example.

The model starts from a one-node German capacity expansion, then adds hydrogen, heat,
gas and electric vehicles. PyPSA's notebook reads six files from a TU Berlin share:

- `network-cem.nc`: the base network (one bus, wind, solar, OCGT, a battery and an
  underground hydrogen store, at 4-hourly snapshots for 2015);
- `heat-load-example.csv`, `electric-vehicle-profile-example.csv`,
  `electric-vehicle-availability-example.csv`, `dsm-profile-example.csv`: load and
  availability series;
- `ninja_weather_country_DE_merra-2_population_weighted.csv`: 40 years of hourly
  weather, 24 MB, of which the example uses the 2015 temperature every fourth hour.

Run by hand, not in CI:

    uv run python ci_scripts/build_sector_coupling_single_node_fixture.py

The script downloads each file once and writes cut-down copies under
`tests/fixtures/pypsa_examples/sector_coupling_single_node/`, so the example runs
offline:

- the base network keeps its inputs and drops the results of an earlier solve that the
  download carries (dispatch, state of charge and prices), which is most of its size;
- the temperature file keeps the 2015 temperature at the network's snapshots;
- the series are rounded to the precision the data carries, which keeps the files small.
  Rounding changes the solution by far less than the solver tolerance.

The demand-side management profile keeps only the hours that the example's two-hour shift
moves onto a snapshot, so the example reads it with a time-based shift.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
import pypsa

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "sector_coupling_single_node"
)
BASE = "https://tubcloud.tu-berlin.de/s/"
NETWORK_URL = BASE + "pzytNg9gtkgPpXc/download/network-cem.nc"
SERIES = {
    "heat_load.csv": (BASE + "mSkHERH8fJCKNXx/download/heat-load-example.csv", 1),
    "electric_vehicle_profile.csv": (
        BASE + "9r5bMSbzzQiqG7H/download/electric-vehicle-profile-example.csv",
        1,
    ),
    "electric_vehicle_availability.csv": (
        BASE + "E3PBWPfYaWwCq7a/download/electric-vehicle-availability-example.csv",
        4,
    ),
    "dsm_profile.csv": (BASE + "K62yACBRTrxLTia/download/dsm-profile-example.csv", 4),
}
WEATHER_URL = (
    BASE + "S4jRAQMP5Te96jW/download/ninja_weather_country_DE_merra-2_population_weighted.csv"
)
RESOLUTION = 4  # hours


def drop_results(network: pypsa.Network) -> None:
    for component in network.components:
        outputs = component.defaults.index[component.defaults["status"] == "Output"]
        for attribute in list(component.dynamic):
            if attribute in outputs:
                component.dynamic[attribute] = component.dynamic[attribute].iloc[:, :0]


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    network = pypsa.Network(NETWORK_URL)
    drop_results(network)
    network.generators_t.p_max_pu = network.generators_t.p_max_pu.round(4)
    network.loads_t.p_set = network.loads_t.p_set.round(1)
    network.export_to_netcdf(
        str(OUTPUT_DIR / "network_cem.nc"), compression={"zlib": True, "complevel": 9}
    )

    for name, (url, decimals) in SERIES.items():
        series = pd.read_csv(url, index_col=0, parse_dates=True).round(decimals)
        if name == "dsm_profile.csv":
            # The example shifts the profile by two hours and reads it at the network's
            # snapshots, so only the hours two before a snapshot are ever read.
            series = series[pd.DatetimeIndex(series.index).hour % RESOLUTION == RESOLUTION - 2]
        series.to_csv(OUTPUT_DIR / name)

    weather = pd.read_csv(WEATHER_URL, skiprows=2, index_col=0, parse_dates=True)
    temperature = weather["temperature"]
    temperature = temperature[pd.DatetimeIndex(temperature.index).year == 2015].iloc[::RESOLUTION]
    # A fixed width, because tests/test_python_versions.py reads a temperature that prints as
    # an old Python version number as a reference to that version.
    temperature.round(3).to_csv(OUTPUT_DIR / "temperature.csv", float_format="%.3f")

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
