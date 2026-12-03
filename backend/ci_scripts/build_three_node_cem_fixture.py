"""Rebuild the committed fixtures for PyPSA's 3-node-cem example.

The model is a capacity expansion of three Australian regions (Victoria, South
Australia and New South Wales) with wind, solar, hydrogen, batteries and HVDC links.
PyPSA's notebook downloads two files:

- `australia-example-p_set.csv`: hourly load per region, AEMO's 2011 demand, which AEMO
  lets anyone use with attribution. This keeps a copy as `p_set.csv`.
- `australia-example-p_max_pu.csv`: hourly wind and solar capacity factors, with two
  header rows (region, then technology). We have no licence to redistribute it, so this
  writes values of our own in the same shape as `p_max_pu.csv` (`synthetic_inputs.py`).

Run by hand, not in CI:

    uv run python ci_scripts/build_three_node_cem_fixture.py

Both files keep every third hour of the first 90 days, so HiGHS solves the linked model
in under a minute. Upstream keeps every third hour of the whole year (`n.snapshots[::3]`,
with a snapshot weighting of 3), which Gurobi solves but which takes HiGHS many minutes.
"""

from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

import pandas as pd
from synthetic_inputs import solar, wind

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "pypsa_examples" / "three_node_cem"
)
P_SET_URL = "https://tubcloud.tu-berlin.de/s/8C6d7z3HxE7yZi9/download/australia-example-p_set.csv"
RESOLUTION = 3  # hours
DAYS = 90
# region: the wind level of synthetic_inputs.wind; South Australia is the windiest.
REGIONS = {"VIC": 0.3, "SA": 0.6, "NSW": 0.1}


def write_p_set() -> None:
    with urllib.request.urlopen(P_SET_URL) as response:  # noqa: S310 - fixed https URL above
        lines = response.read().decode().splitlines()
    body = lines[1:][: 24 * DAYS][::RESOLUTION]
    (OUTPUT_DIR / "p_set.csv").write_text("\n".join([lines[0], *body]) + "\n")


def write_p_max_pu() -> None:
    times = pd.date_range("2011-01-01", periods=24 * DAYS // RESOLUTION, freq=f"{RESOLUTION}h")
    columns = {}
    for seed, (region, level) in enumerate(REGIONS.items(), start=31):
        columns[(region, "onwind")] = wind(times, seed=seed, level=level, southern=True)
        columns[(region, "solar")] = solar(times, seed=seed + 10, southern=True)
    pd.DataFrame(columns, index=times).to_csv(OUTPUT_DIR / "p_max_pu.csv")


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    if "--p-max-pu-only" not in sys.argv:
        write_p_set()
    write_p_max_pu()
    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
