"""Rebuild the committed NetCDF fixture that an older PyPSA wrote.

Reading a file written by a different version of the framework than the one installed
is the case the direct reader exists for, and it cannot be produced by the installed
PyPSA. This writes one with an old version in a throwaway environment, so a version
that contradicts this workspace's pins never enters the project environment.

Run by hand, not in CI:

    uv run python ci_scripts/build_old_writer_fixture.py

The result is small enough to commit, so the suite needs no network access and no
second PyPSA version resolved into anyone's environment.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

# The oldest version worth proving against: it predates `Process`, so its component
# vocabulary is a strict subset of what the pinned runtime knows.
WRITER_VERSION = "0.35.2"

OUTPUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "written_by_an_old_pypsa.nc"

# Runs inside the throwaway environment, so it may only use that PyPSA and the stdlib.
_BUILD = """
import sys
import pypsa

path = sys.argv[1]
network = pypsa.Network()
network.name = "old writer"
network.set_snapshots(range(6))

network.add("Carrier", "AC")
network.add("Carrier", "gas", co2_emissions=0.2)
network.add("Bus", ["north", "south"], v_nom=380.0, carrier="AC")
network.add(
    "Generator",
    ["gas1", "wind1"],
    bus=["north", "south"],
    carrier=["gas", "AC"],
    p_nom=[100.0, 50.0],
    marginal_cost=[45.0, 0.0],
)
# A per-timestep series, so the dynamic pass has something to read.
network.generators_t.p_max_pu["wind1"] = [0.1, 0.4, 0.9, 0.6, 0.3, 0.2]
network.add("Load", "demand", bus="north", p_set=80.0)
network.add("Line", "n-s", bus0="north", bus1="south", x=0.1, r=0.01, s_nom=200.0)
# A standard type, so build_type_names_to_keep has a row to recognise as one PyPSA ships.
network.add(
    "Line",
    "typed",
    bus0="north",
    bus1="south",
    type="243-AL1/39-ST1A 20.0",
    length=10.0,
    num_parallel=1.0,
)
network.add("StorageUnit", "battery", bus="south", p_nom=20.0, max_hours=4.0)
network.add("Store", "tank", bus="north", e_nom=500.0)
network.add("Link", "n2s", bus0="north", bus1="south", p_nom=30.0, efficiency=0.95)
network.add("ShuntImpedance", "shunt", bus="north", g=0.5)
network.add("GlobalConstraint", "co2", sense="<=", constant=1000.0)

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
