"""Copy PyPSA's bundled example networks into the committed fixtures.

Several of the upstream examples under `docs/examples/pypsa/` start from a network that
`pypsa.examples` downloads from data.pypsa.org. The notebooks read these copies instead, so
they run offline and do not depend on a third party staying up.

Run by hand, not in CI:

    uv run python ci_scripts/build_pypsa_example_networks.py

`scigrid_de` is cut to its first snapshot, which is the only one the SCLOPF example
solves, to keep a 24-hour copy of 1,400 generators out of the repository.

NetCDF records when it was written, so a re-run changes the bytes of every file. Run this
when the pinned PyPSA version changes, not to check that it still works.
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path

import pypsa

OUTPUT = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "pypsa_examples"


def _first_snapshot(network: pypsa.Network) -> pypsa.Network:
    network.set_snapshots(network.snapshots[:1])
    return network


NETWORKS: dict[str, Callable[[], pypsa.Network]] = {
    "model_energy": pypsa.examples.model_energy,
    "ac_dc_meshed": pypsa.examples.ac_dc_meshed,
    "storage_hvdc": pypsa.examples.storage_hvdc,
    "scigrid_de": lambda: _first_snapshot(pypsa.examples.scigrid_de()),
}


def main() -> int:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for name, load in NETWORKS.items():
        path = OUTPUT / f"{name}.nc"
        load().export_to_netcdf(path)
        print(f"{path.relative_to(OUTPUT.parents[2])}  {path.stat().st_size / 1e3:.0f} kB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
