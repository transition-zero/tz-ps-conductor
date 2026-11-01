"""Rebuild the committed fixtures for PyPSA's 3-node-cem example.

The model is a capacity expansion of three Australian regions (Victoria, South
Australia and New South Wales) with wind, solar, hydrogen, batteries and HVDC links.
PyPSA's notebook reads two files from a TU Berlin share:

- `australia-example-p_max_pu.csv`: hourly wind and solar capacity factors, with
  two header rows (region, then technology);
- `australia-example-p_set.csv`: hourly load per region.

Run by hand, not in CI:

    uv run python ci_scripts/build_three_node_cem_fixture.py

The script downloads each file once and writes a copy under
`tests/fixtures/pypsa_examples/three_node_cem/` that keeps every third hour of the
first 90 days, so the example runs offline and HiGHS solves the linked model in under a
minute. Upstream keeps every third hour of the whole year (`n.snapshots[::3]`, with a
snapshot weighting of 3), which Gurobi solves but which takes HiGHS many minutes. The
header rows are kept as they are, so the files read back with the same
`pandas.read_csv` calls as the originals.
"""

from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

OUTPUT_DIR = (
    Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "pypsa_examples" / "three_node_cem"
)
FILES = {
    "p_max_pu.csv": (
        "https://tubcloud.tu-berlin.de/s/oPQbAebrciFBZP2/download/australia-example-p_max_pu.csv",
        2,
    ),
    "p_set.csv": (
        "https://tubcloud.tu-berlin.de/s/8C6d7z3HxE7yZi9/download/australia-example-p_set.csv",
        1,
    ),
}
RESOLUTION = 3  # hours
DAYS = 90


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, (url, header_rows) in FILES.items():
        with urllib.request.urlopen(url) as response:  # noqa: S310 - fixed https URLs above
            lines = response.read().decode().splitlines()
        body = lines[header_rows:][: 24 * DAYS][::RESOLUTION]
        (OUTPUT_DIR / name).write_text("\n".join([*lines[:header_rows], *body]) + "\n")

    for path in sorted(OUTPUT_DIR.iterdir()):
        print(f"wrote {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
