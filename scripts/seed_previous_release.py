"""Fill a storage root through the Python API of the last published release.

The last release's interpreter runs this file, never the branch's, so the branch's
formatting and type checks leave it alone and it must call only long-lived API. Keep the
calls here to the few that `backend/tests/test_previous_release_upgrade.py` reads back.

`seed-with-the-last-release.sh` sets TZ_PS_CONDUCTOR_CONFIG and runs this; it writes a
manifest of what it made, so the reader asserts against what the release wrote rather
than against values repeated in two places.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

PROJECT = "the last release"
INLINE_NETWORK = "short-market"
PARQUET_NETWORK = "hourly-demand"
IMPORTED_NETWORK = "imported-market"
IMPORT_ID = "seed-import"
INLINE_TIMESTEP_COUNT = 12
PARQUET_TIMESTEP_COUNT = 600
SLICE_OFFSET = 100
SLICE_LIMIT = 24
LOG_LINE_LIMIT = 50


def main() -> None:
    arguments = _parse_arguments()
    from tz_ps_conductor import Project

    project = Project.create(PROJECT, "written by the release before this build")
    inline_values = _add_the_inline_network(project)
    parquet_values = _add_the_parquet_network(project)
    _import_a_network_file(project, arguments.root)
    run = _solve_the_inline_network(project)
    manifest = {
        "tag": arguments.tag,
        "version": arguments.version,
        "kind": arguments.kind,
        "root": str(arguments.root),
        "project": PROJECT,
        "networks": [INLINE_NETWORK, PARQUET_NETWORK, IMPORTED_NETWORK],
        "inline_series": {
            "network": INLINE_NETWORK,
            "url_token": "loads",
            "attribute": "p_set",
            "component_name": "demand",
            "values": inline_values,
        },
        "sliced_series": {
            "network": PARQUET_NETWORK,
            "url_token": "loads",
            "attribute": "p_set",
            "component_name": "demand",
            "offset": SLICE_OFFSET,
            "limit": SLICE_LIMIT,
            "values": parquet_values[SLICE_OFFSET : SLICE_OFFSET + SLICE_LIMIT],
        },
        "run": run,
    }
    arguments.manifest.parent.mkdir(parents=True, exist_ok=True)
    arguments.manifest.write_text(json.dumps(manifest, indent=1), encoding="utf-8")


def _parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--kind", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--version", required=True)
    return parser.parse_args()


def _add_the_inline_network(project: object) -> list[float]:
    """Short enough that the warehouse keeps its series in the stored document."""
    from tz_ps_conductor import Network

    values = [100.0 + hour for hour in range(INLINE_TIMESTEP_COUNT)]
    network = Network(INLINE_NETWORK, "pypsa")
    network.set_timesteps(_build_timesteps(INLINE_TIMESTEP_COUNT))
    network.add_component("Bus", "electricity")
    network.add_component("Load", "demand", bus="electricity", p_set=values)
    network.add_component(
        "Generator", "gas", bus="electricity", p_nom=1000.0, marginal_cost=50.0
    )
    project.save_network(network, title="created by the last release")
    return values


def _add_the_parquet_network(project: object) -> list[float]:
    """Long enough that the warehouse keeps its series in parquet beside the document."""
    from tz_ps_conductor import Network

    values = [float(hour % 97) for hour in range(PARQUET_TIMESTEP_COUNT)]
    network = Network(PARQUET_NETWORK, "pypsa")
    network.set_timesteps(_build_timesteps(PARQUET_TIMESTEP_COUNT))
    network.add_component("Bus", "electricity")
    network.add_component("Load", "demand", bus="electricity", p_set=values)
    project.save_network(network, title="created by the last release")
    return values


def _import_a_network_file(project: object, root: Path) -> None:
    import pypsa

    reference = pypsa.Network()
    reference.set_snapshots(_build_timesteps(4))
    reference.add("Bus", "electricity")
    reference.add("Load", "demand", bus="electricity", p_set=250.0)
    path = root.parent / "imported.nc"
    reference.export_to_netcdf(str(path))
    project.import_network(
        IMPORTED_NETWORK,
        path,
        file_format="pypsa-netcdf",
        title="imported by the last release",
        import_id=IMPORT_ID,
    )


def _solve_the_inline_network(project: object) -> dict[str, object]:
    from tz_ps_conductor.dependencies import get_runner, stop_persistence, stop_runner

    try:
        run = asyncio.run(_solve(project))
        status = run.get_status().value
        if status != "succeeded":
            raise SystemExit(f"the seeding solve ended {status}: {run.find_outcome()}")
        log = get_runner().runs.read_log(run.run_id, limit=LOG_LINE_LIMIT)
        if not log.lines:
            raise SystemExit("the seeding solve wrote no solver log")
        return {"run_id": run.run_id, "status": status, "first_log_line": log.lines[0].text}
    finally:
        stop_runner()
        stop_persistence()


async def _solve(project: object) -> object:
    network = project.get_network(INLINE_NETWORK)
    return await network.solve()


def _build_timesteps(count: int) -> list[str]:
    return [_build_timestep(hour) for hour in range(count)]


def _build_timestep(hour: int) -> str:
    day, rest = divmod(hour, 24)
    return f"2030-01-{1 + day:02d}T{rest:02d}:00:00"


# Each solve runs in a child process started with spawn, which imports this module as
# __main__, so the seeding must not run on an import.
if __name__ == "__main__":
    main()
