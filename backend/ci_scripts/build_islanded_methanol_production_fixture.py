"""Rebuild the committed fixtures for PyPSA's islanded-methanol-production example.

The model sizes an island that makes methanol from wind and solar power: batteries,
electrolysis, hydrogen storage, direct air capture and methanolisation. PyPSA's
notebook reads two files over the network:

- the technology-data cost table `costs_2030.csv` from the PyPSA/technology-data
  repository (branch `master`, so the values move over time);
- a year of hourly wind and solar capacity factors for the south of Argentina from
  model.energy.

Run by hand, not in CI:

    uv run python ci_scripts/build_islanded_methanol_production_fixture.py

The script downloads each file once and writes cut-down copies under
`tests/fixtures/pypsa_examples/islanded_methanol_production/`, so the example runs
offline. The cost file keeps only the technologies the example uses and only the
columns the example reads. The time series keeps every fourth hour, which is the
resolution the example itself uses (`RESOLUTION = 4`).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "islanded_methanol_production"
)
COSTS_URL = "https://raw.githubusercontent.com/PyPSA/technology-data/master/outputs/costs_2030.csv"
SERIES_URL = "https://model.energy/data/time-series-ca2bcb9e843aeb286cd6295854c885b6.csv"

TECHNOLOGIES = [
    "onwind",
    "solar",
    "battery inverter",
    "battery storage",
    "electrolysis",
    "OCGT",
    "hydrogen storage tank type 1 including compressor",
    "direct air capture",
    "CO2 storage tank",
    "methanolisation",
    "General liquid hydrocarbon storage (crude)",
]
RESOLUTION = 4  # hours


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    costs = pd.read_csv(COSTS_URL)
    costs = costs[costs["technology"].isin(TECHNOLOGIES)][
        ["technology", "parameter", "value", "unit"]
    ]
    missing = set(TECHNOLOGIES) - set(costs["technology"])
    if missing:
        raise SystemExit(f"technology-data no longer lists {sorted(missing)}")
    costs.to_csv(OUTPUT_DIR / "costs_2030.csv", index=False)

    series = pd.read_csv(SERIES_URL, index_col=0, parse_dates=True)[::RESOLUTION]
    series.to_csv(OUTPUT_DIR / "time_series.csv")

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
