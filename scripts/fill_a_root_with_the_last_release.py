"""Fill a storage root through the Python API of the last published release.

A published release's interpreter runs this file, never the branch's, so the branch's
formatting and type checks leave it alone and it must call only long-lived API. Keep the
calls here to the few that `backend/tests/test_reading_the_last_release_data.py` reads back.
The newest release and, when that is a pre-release, the newest full release both run it,
so every call it makes must exist in both.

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
SOLVED_NETWORK = "solved-market"
IMPORT_ID = "seed-import"
# A column the registry declares nothing about, which the import keeps in the component's
# `unmapped` mapping rather than as an attribute.
UNMAPPED_COLUMN = "seed_note"
UNMAPPED_VALUE = "kept by the import"
INLINE_TIMESTEP_COUNT = 12
PARQUET_TIMESTEP_COUNT = 600
SLICE_OFFSET = 100
SLICE_LIMIT = 24
# Above the 10,000 lines of DEFAULT_LOG_HEAD_LINES and DEFAULT_LOG_TAIL_LINES together,
# so the read answers every line the store kept rather than the last page of them.
LOG_LINE_LIMIT = 10_001


def main() -> None:
    arguments = _parse_arguments()
    from tz_ps_conductor import Project
    from tz_ps_conductor.dependencies import stop_persistence, stop_runner

    try:
        manifest = _fill_the_root(Project, arguments)
    finally:
        stop_runner()
        stop_persistence()
    arguments.manifest.parent.mkdir(parents=True, exist_ok=True)
    arguments.manifest.write_text(json.dumps(manifest, indent=1), encoding="utf-8")


def _fill_the_root(project_class: object, arguments: argparse.Namespace) -> dict[str, object]:
    project = project_class.create(PROJECT, "written by the release before this build")
    inline_values = _add_the_inline_network(project)
    parquet_values = _add_the_parquet_network(project)
    unmapped = _import_a_network_file(project, arguments.root)
    run = _solve_a_network_of_its_own(project, arguments.kind)
    return {
        "tag": arguments.tag,
        "kind": arguments.kind,
        "root": str(arguments.root),
        "project": PROJECT,
        "projects": _record_every_project(project_class),
        "inline_series": {
            "network": INLINE_NETWORK,
            "url_token": "loads",
            "attribute": "p_set",
            "component_name": "demand",
            "values": inline_values,
        },
        "parquet_series": {
            "network": PARQUET_NETWORK,
            "url_token": "loads",
            "attribute": "p_set",
            "component_name": "demand",
            "values": parquet_values,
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
        "unmapped": unmapped,
        "run": run,
    }


def _parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--kind", required=True)
    parser.add_argument("--tag", required=True)
    return parser.parse_args()


def _add_the_inline_network(project: object) -> list[float]:
    """Short enough that the warehouse keeps its series in the stored document. It is
    saved twice, so a versioned backend holds one older version whose values differ from
    the current ones, and a read of that version cannot pass by answering the current
    one."""
    older = _build_values(INLINE_TIMESTEP_COUNT, offset=0.0)
    _save_a_market(project, INLINE_NETWORK, older)
    current = _build_values(INLINE_TIMESTEP_COUNT, offset=7.25)
    # Two non-finite numbers, which the stored document holds as spellings rather than as
    # numbers: a read that answers 0.0, or drops the value, fails. They go in the network
    # no solve reads, because a solver refuses them.
    current[-2] = float("nan")
    current[-1] = float("inf")
    _save_a_further_version(project, INLINE_NETWORK, current)
    return current


def _add_the_parquet_network(project: object) -> list[float]:
    """Longer than the 512 of DEFAULT_MAX_INLINE_SERIES_LENGTH, so the warehouse keeps
    its series in parquet beside the document."""
    values = [float(hour % 97) + 0.125 for hour in range(PARQUET_TIMESTEP_COUNT)]
    _save_a_market(project, PARQUET_NETWORK, values)
    return values


# A fraction in every value, so a read that rounds or truncates a stored number fails.
def _build_values(count: int, *, offset: float) -> list[float]:
    return [100.5 + offset + hour * 0.25 for hour in range(count)]


def _build_a_market(name: str, values: list[float]) -> object:
    from tz_ps_conductor import Network

    network = Network(name, "pypsa")
    network.set_timesteps(_build_timesteps(len(values)))
    network.add_component("Bus", "electricity")
    network.add_component("Load", "demand", bus="electricity", p_set=values)
    # p_nom_extendable away from its default, so the comparison covers a boolean.
    network.add_component(
        "Generator",
        "gas",
        bus="electricity",
        p_nom=1000.0,
        marginal_cost=50.0,
        p_nom_extendable=True,
    )
    return network


def _save_a_market(project: object, name: str, values: list[float]) -> None:
    project.save_network(_build_a_market(name, values), title="created by the last release")


def _save_a_further_version(project: object, name: str, values: list[float]) -> None:
    project.save_network_version(
        _build_a_market(name, values), title="changed by the last release"
    )


def _import_a_network_file(project: object, root: Path) -> dict[str, object]:
    import pypsa

    reference = pypsa.Network()
    reference.set_snapshots(_build_timesteps(4))
    reference.add("Bus", "electricity")
    reference.add("Load", "demand", bus="electricity", p_set=250.0)
    reference.loads[UNMAPPED_COLUMN] = UNMAPPED_VALUE
    path = root.parent / "imported.nc"
    reference.export_to_netcdf(str(path))
    project.import_network(
        IMPORTED_NETWORK,
        path,
        file_format="pypsa-netcdf",
        title="imported by the last release",
        import_id=IMPORT_ID,
    )
    return _record_the_unmapped_value(project)


# The import keeps an undeclared column in `unmapped`, and a read that drops that mapping
# answers a component the file's own values are missing from. A release that keeps none
# fails the seeding, because the manifest must claim nothing the root does not hold.
def _record_the_unmapped_value(project: object) -> dict[str, object]:
    network = project.get_network(IMPORTED_NETWORK)
    [load] = [
        component
        for component in network.components
        if component.component_type == "Load" and component.name == "demand"
    ]
    kept = dict(load.unmapped)
    if kept.get(UNMAPPED_COLUMN) != UNMAPPED_VALUE:
        raise SystemExit(f"the import kept no {UNMAPPED_COLUMN!r} in unmapped, only {kept}")
    return {
        "network": IMPORTED_NETWORK,
        "component_type": "Load",
        "component_name": "demand",
        "values": kept,
    }


# A solve writes a new current version, so it takes a network of its own and leaves the
# saved shape of the other networks as the current version the reader opens.
def _solve_a_network_of_its_own(project: object, kind: str) -> dict[str, object]:
    from tz_ps_conductor.dependencies import get_runner

    _save_a_market(project, SOLVED_NETWORK, _build_values(INLINE_TIMESTEP_COUNT, offset=0.0))
    run = asyncio.run(_solve(project))
    status = run.get_status().value
    if status != "succeeded":
        raise SystemExit(f"the seeding solve ended {status}: {run.find_outcome()}")
    runs = get_runner().runs
    log = runs.read_log(run.run_id, limit=LOG_LINE_LIMIT)
    if not log.lines:
        raise SystemExit("the seeding solve wrote no solver log")
    objective = runs.get(run.run_id).objective
    if objective is None:
        raise SystemExit("the seeding solve recorded no objective")
    if kind != "NON_VERSIONED":
        # An input version after the solve, so the solved version is no longer the current
        # one and a results read that answered the current version answers other values.
        # A backend that keeps one version would lose the results to this save.
        changed = _build_values(INLINE_TIMESTEP_COUNT, offset=3.5)
        _save_a_further_version(project, SOLVED_NETWORK, changed)
    return {
        "network": SOLVED_NETWORK,
        "run_id": run.run_id,
        "status": status,
        "objective": objective,
        "output_version_id": runs.get(run.run_id).output_version_id,
        "log_lines": [line.text for line in log.lines],
        "results": _record_the_results(project),
    }


async def _solve(project: object) -> object:
    network = project.get_network(SOLVED_NETWORK)
    return await network.solve()


# The results read is its own path: it finds the version holding the outputs rather than
# taking the current one, which on a versioned backend is an input saved after the solve.
def _record_the_results(project: object) -> dict[str, object]:
    results = project.get_results(SOLVED_NETWORK)
    if not results.components:
        raise SystemExit("the solved version holds no components")
    return {
        "version_id": results.version,
        "components": _record_the_components(results),
    }


def _record_every_project(project_class: object) -> dict[str, object]:
    """What the reader compares against: every project the root holds, the demo project
    `tz-ps-conductor seed` makes included."""
    return {
        project.name: {
            "description": project.description,
            "networks": _record_every_network(project),
        }
        for project in project_class.list_projects()
    }


def _record_every_network(project: object) -> dict[str, object]:
    return {
        network.name: {
            "version_id": network.version,
            "versions": _record_every_version(project, network.name),
        }
        for network in project.list_networks()
    }


def _record_every_version(project: object, name: str) -> dict[str, object]:
    """Every version the record holds, each opened by its own id, so the reader compares
    an older version's values as well as the current ones."""
    return {
        version.version_id: _record_one_version(
            version, project.get_network(name, version_id=version.version_id)
        )
        for version in project.list_versions(name)
    }


# The version's own facts as well as its content: a title, a status, a parent and the run
# or the import that wrote it are stored data, which a read must answer unchanged.
def _record_one_version(version: object, network: object) -> dict[str, object]:
    return {
        "info": version.model_dump(mode="json"),
        "timesteps": list(network.timesteps),
        "components": _record_the_components(network),
    }


def _record_the_components(network: object) -> list[dict[str, object]]:
    return sorted(
        (
            {
                "component_type": component.component_type,
                "name": component.name,
                "attributes": component.model_dump(mode="json"),
            }
            for component in network.components
        ),
        key=lambda recorded: (recorded["component_type"], recorded["name"]),
    )


def _build_timesteps(count: int) -> list[str]:
    return [_build_timestep(hour) for hour in range(count)]


def _build_timestep(hour: int) -> str:
    day, rest = divmod(hour, 24)
    return f"2030-01-{1 + day:02d}T{rest:02d}:00:00"


# Each solve runs in a child process started with spawn, which imports this module as
# __main__, so the seeding must not run on an import.
if __name__ == "__main__":
    main()
