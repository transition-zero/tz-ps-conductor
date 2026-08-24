"""NetCDF fixtures the suite writes for itself, so the import checks need no download.

The import checks are differential: read one file two ways, our way and the framework's,
and assert they agree. That needs a file the framework can read, not a particular one,
so generating it removes the only reason those checks were skipped everywhere except a
machine with a 45 MB third-party download on it.

What generating cannot do is surprise anyone: a written network holds what somebody
thought to put in it. The pinned real network stays opt-in beside these for the cases
nobody has thought of yet.
"""

from __future__ import annotations

from pathlib import Path

import pypsa

# Enough to exercise every pass: statics, the dynamic pass, standard types, and values
# the framework declares no attribute for. Small, because breadth is the point here and
# scale is a separate fixture.
_SNAPSHOTS = 6


def at_scale(path: Path, buses: int = 60, generators: int = 6000) -> Path:
    """Wide rather than deep: many components, few snapshots.

    The cost the import pays is per component, and a file with a series per component
    would be large enough to slow every run without testing anything the representative
    network does not already cover.
    """
    network = pypsa.Network()
    network.name = "generated at scale"
    network.set_snapshots(range(_SNAPSHOTS))
    network.add("Carrier", "AC")
    network.add("Bus", [f"b{i}" for i in range(buses)], v_nom=380.0, carrier="AC")
    network.add(
        "Generator",
        [f"g{i}" for i in range(generators)],
        bus=[f"b{i % buses}" for i in range(generators)],
        p_nom=100.0,
        marginal_cost=5.0,
    )
    network.export_to_netcdf(path)
    return path


# Written by a PyPSA older than the pinned one, which the installed PyPSA cannot
# produce. Rebuild with `uv run python ci_scripts/build_old_writer_fixture.py`.
OLD_WRITER = Path(__file__).parent / "fixtures" / "written_by_an_old_pypsa.nc"
