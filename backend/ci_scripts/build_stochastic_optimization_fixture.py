"""Rebuild the committed fixture for PyPSA's stochastic-optimization example.

The model sizes solar, wind, gas and lignite generators for a one-node system with a
constant load, under three gas prices. PyPSA's notebook downloads a year of hourly series
for Germany. We have no licence to redistribute it, so this writes solar and wind
capacity factors of our own in the same shape (`synthetic_inputs.py`), every third hour,
which is the resolution the example uses (`FREQ = "3h"`).

Run by hand, not in CI:

    uv run python ci_scripts/build_stochastic_optimization_fixture.py

The output is the same byte for byte on each run.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
from synthetic_inputs import solar, wind

OUTPUT = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "stochastic_optimization"
    / "time_series.csv"
)
RESOLUTION = 3  # hours


def main() -> int:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    times = pd.date_range("2015-01-01", "2015-12-31 23:00", freq=f"{RESOLUTION}h")
    series = pd.DataFrame(
        {"solar": solar(times, seed=21), "onwind": wind(times, seed=22)}, index=times
    )
    series.to_csv(OUTPUT)
    print(f"wrote {OUTPUT} ({OUTPUT.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
