"""Rebuild the committed fixture for PyPSA's stochastic-optimization example.

The model sizes solar, wind, gas and lignite generators for a one-node system with a
constant load, under three gas prices. PyPSA's notebook reads one file from a TU Berlin
share: a year of hourly load, wind, solar and price series for Germany in 2015.

Run by hand, not in CI:

    uv run python ci_scripts/build_stochastic_optimization_fixture.py

The script downloads the file once and writes a cut-down copy,
`tests/fixtures/pypsa_examples/stochastic_optimization/time_series.csv`, so the example
runs offline. The copy keeps the two series the example uses (`solar` and `onwind`) at
every third hour, which is the resolution the example itself uses (`FREQ = "3h"`).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

OUTPUT = (
    Path(__file__).resolve().parents[1]
    / "tests"
    / "fixtures"
    / "pypsa_examples"
    / "stochastic_optimization"
    / "time_series.csv"
)
SERIES_URL = "https://tubcloud.tu-berlin.de/s/pKttFadrbTKSJKF/download/time-series-lecture-2.csv"
RESOLUTION = 3  # hours
COLUMNS = ["solar", "onwind"]


def main() -> int:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    series = pd.read_csv(SERIES_URL, index_col=0, parse_dates=True)[COLUMNS].iloc[::RESOLUTION]
    series.to_csv(OUTPUT)
    print(f"wrote {OUTPUT} ({OUTPUT.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
