"""NetCDF fixtures the suite writes for itself, so the import checks need no download.

The import checks are differential: read one file two ways, our way and the framework's,
and assert they agree. That needs a file the framework can read, not a particular one,
so generating it removes the only reason those checks were skipped everywhere except a
machine with a 45 MB third-party download on it.

What generating cannot do is surprise anyone. Every trap this reader had to learn about
came from real data - values the framework declares no attribute for, blank catalogue
cells, a structured snapshot index - so the shapes below are the ones already known to
be awkward, deliberately written in. The pinned real network stays opt-in beside these
for the cases nobody has thought of yet.
"""

from __future__ import annotations

from pathlib import Path

import pypsa

# Enough to exercise every pass: statics, the dynamic pass, standard types, and values
# the framework declares no attribute for. Small, because breadth is the point here and
# scale is a separate fixture.
_SNAPSHOTS = 6

# A line type PyPSA ships, so build_type_names_to_keep has a row it must recognise as standard
# and drop, next to one it must keep.
_SHIPPED_LINE_TYPE = "243-AL1/39-ST1A 20.0"

# Not 1, because an import that drops a weighting reads it as 1 at every snapshot, and
# different from each other, because an import that mixes them up must fail too.
_SNAPSHOT_WEIGHTINGS = {"objective": 2.0, "generators": 3.0, "stores": 4.0}


def _set_snapshot_weightings(network: pypsa.Network) -> None:
    for name, value in _SNAPSHOT_WEIGHTINGS.items():
        network.snapshot_weightings[name] = value


def representative(path: Path) -> Path:
    network = pypsa.Network()
    network.name = "generated"
    network.set_snapshots(range(_SNAPSHOTS))
    _set_snapshot_weightings(network)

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
    network.generators_t.p_max_pu["wind1"] = [0.1, 0.4, 0.9, 0.6, 0.3, 0.2]
    network.add("Load", "demand", bus="north", p_set=80.0)
    network.add("Line", "n-s", bus0="north", bus1="south", x=0.1, r=0.01, s_nom=200.0)
    network.add(
        "Line",
        "typed",
        bus0="north",
        bus1="south",
        type=_SHIPPED_LINE_TYPE,
        length=10.0,
        num_parallel=1.0,
    )
    network.add("StorageUnit", "battery", bus="south", p_nom=20.0, max_hours=4.0)
    network.add("Store", "tank", bus="north", e_nom=500.0)
    network.add("Link", "n2s", bus0="north", bus1="south", p_nom=30.0, efficiency=0.95)
    network.add("ShuntImpedance", "shunt", bus="north", g=0.5)
    network.add("GlobalConstraint", "co2", sense="<=", constant=1000.0)

    # A type row nobody ships, so the import has one to keep beside the one it drops.
    network.add(
        "LineType",
        "house-special",
        f_nom=50.0,
        r_per_length=0.1,
        x_per_length=0.3,
        c_per_length=10.0,
        i_nom=0.5,
    )

    network.export_to_netcdf(path)
    return path


def at_scale(path: Path, buses: int = 60, generators: int = 6000) -> Path:
    """Wide rather than deep: many components, few snapshots.

    The cost the import pays is per component, and a file with a series per component
    would be large enough to slow every run without testing anything the representative
    network does not already cover.
    """
    network = pypsa.Network()
    network.name = "generated at scale"
    network.set_snapshots(range(_SNAPSHOTS))
    _set_snapshot_weightings(network)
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
