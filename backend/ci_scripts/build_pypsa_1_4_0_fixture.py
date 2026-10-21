"""Rebuild the committed NetCDF fixture that PyPSA 1.4.0 wrote.

A file written by PyPSA 1.4.0 must stay one after the workspace moves to a later
PyPSA, so this writes it in a throwaway environment that pins 1.4.0 itself.

Run by hand, not in CI:

    uv run python ci_scripts/build_pypsa_1_4_0_fixture.py
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

WRITER_VERSION = "1.4.0"

OUTPUT = (
    Path(__file__).resolve().parents[1]
    / "libs"
    / "tz_ps_reader_pypsa"
    / "tests"
    / "fixtures"
    / "written_by_pypsa_1_4_0.nc"
)

# Runs inside the throwaway environment, so it may only use that PyPSA and the stdlib.
_BUILD = """
import sys
import pypsa

path = sys.argv[1]
network = pypsa.Network()
network.name = "commitment"
network.set_snapshots(["t0", "t1", "t2"])

network.add("Bus", "zone_1")
network.add("Load", "demand", bus="zone_1")
network.loads_t.p_set["demand"] = [0.0, 100.0, 0.0]
network.add(
    "Generator",
    "gas",
    bus="zone_1",
    p_nom=100.0,
    p_min_pu=1.0,
    committable=True,
    marginal_cost=0.0,
    up_time_before=0,
)
network.generators_t.start_up_cost["gas"] = [100.0, 200.0, 400.0]

network.export_to_netcdf(path)
"""


def main() -> int:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(
        [
            "uv",
            "run",
            "--isolated",
            "--with",
            f"pypsa=={WRITER_VERSION}",
            "python",
            "-c",
            _BUILD,
            str(OUTPUT),
        ],
        check=False,
    )
    if completed.returncode != 0:
        return completed.returncode
    print(f"wrote {OUTPUT} with pypsa=={WRITER_VERSION} ({OUTPUT.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
