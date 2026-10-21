"""Rebuild the committed fixtures for PyPSA's capacity-expansion-planning-single-node example.

The model sizes wind, solar, a battery and hydrogen storage for one electricity bus
over a year. PyPSA's notebook reads two files over the network:

- the technology-data cost table `costs_2030.csv` from the PyPSA/technology-data
  repository (branch `master`, so the values move over time);
- a year of hourly load and capacity-factor series from a TU Berlin share.

Run by hand, not in CI:

    uv run python ci_scripts/build_capacity_expansion_planning_single_node_fixture.py

The script downloads each file once and writes cut-down copies under
`tests/fixtures/pypsa_examples/capacity_expansion_planning_single_node/`, so the
example runs offline. The cost file keeps only the technologies the example uses and
only the columns the example reads. The time series keeps every third hour, which is
the resolution the example itself uses (`RESOLUTION = 3`).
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
    / "capacity_expansion_planning_single_node"
)
COSTS_URL = "https://raw.githubusercontent.com/PyPSA/technology-data/master/outputs/costs_2030.csv"
SERIES_URL = "https://tubcloud.tu-berlin.de/s/9toBssWEdaLgHzq/download/time-series.csv"

TECHNOLOGIES = [
    "onwind",
    "solar",
    "battery inverter",
    "battery storage",
    "electrolysis",
    "OCGT",
    "hydrogen storage underground",
]
RESOLUTION = 3  # hours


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
