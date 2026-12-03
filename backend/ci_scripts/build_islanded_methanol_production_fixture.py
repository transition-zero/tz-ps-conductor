"""Rebuild the committed fixtures for PyPSA's islanded-methanol-production example.

The model sizes an island that makes methanol from wind and solar power: batteries,
electrolysis, hydrogen storage, direct air capture and methanolisation. PyPSA's notebook
downloads a technology-data cost table and a year of hourly wind and solar capacity
factors for the south of Argentina. We have no licence to redistribute either, so this
writes values of our own in the same shape (`synthetic_inputs.py`):

- `costs_2030.csv`: the technologies and columns the example reads;
- `time_series.csv`: a windy southern-hemisphere site, every fourth hour, which is the
  resolution the example uses (`RESOLUTION = 4`).

Run by hand, not in CI:

    uv run python ci_scripts/build_islanded_methanol_production_fixture.py

The output is the same byte for byte on each run.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
from synthetic_inputs import cost_table, solar, wind

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "islanded_methanol_production"
)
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
    cost_table(TECHNOLOGIES).to_csv(OUTPUT_DIR / "costs_2030.csv", index=False)

    times = pd.date_range("2011-01-01", "2011-12-30 23:00", freq=f"{RESOLUTION}h")
    series = pd.DataFrame(
        {
            "onwind": wind(times, seed=11, level=1.5, southern=True),
            "solar": solar(times, seed=12, southern=True),
        },
        index=times,
    )
    series.to_csv(OUTPUT_DIR / "time_series.csv")

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
