"""Rebuild the committed fixtures for PyPSA's capacity-expansion-planning-single-node example.

The model sizes wind, solar, a battery and hydrogen storage for one electricity bus
over a year. PyPSA's notebook downloads a technology-data cost table and a year of
hourly load and capacity factors. We have no licence to redistribute either, so this
writes values of our own in the same shape (`synthetic_inputs.py`):

- `costs_2030.csv`: the technologies and columns the example reads;
- `time_series.csv`: load and capacity factors for 2019, every third hour, which is the
  resolution the example uses (`RESOLUTION = 3`).

Run by hand, not in CI:

    uv run python ci_scripts/build_capacity_expansion_planning_single_node_fixture.py

The output is the same byte for byte on each run.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
from synthetic_inputs import cost_table, load, solar, wind

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "capacity_expansion_planning_single_node"
)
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
    cost_table(TECHNOLOGIES).to_csv(OUTPUT_DIR / "costs_2030.csv", index=False)

    times = pd.date_range("2019-01-01", "2019-12-31 23:00", freq=f"{RESOLUTION}h")
    series = pd.DataFrame(
        {
            "load_mw": load(times, seed=1, mean=7500).round(2),
            "pv_pu": solar(times, seed=2),
            "wind_pu": wind(times, seed=3),
        },
        index=pd.Index(times, name="timestamp"),
    )
    series.to_csv(OUTPUT_DIR / "time_series.csv")

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
