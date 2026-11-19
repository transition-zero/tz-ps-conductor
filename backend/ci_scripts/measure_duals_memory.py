"""Measure the peak memory of a PyPSA solve with ``assign_all_duals`` off and on.

Run by hand, not in CI, on a machine with no other heavy work:

    uv run python ci_scripts/measure_duals_memory.py [--repeats 3] [--out results.jsonl]
        [--cases quickstart-3,iberia-year]

Each measurement is one process of its own. It writes the network's input handover to a
scratch folder, solves it through ``LocalProcessSolver`` with the PyPSA solver, as a run
does, and reports the solve process's peak resident set size, which the operating system
keeps (``ru_maxrss`` of the waited-for child), and its peak footprint sampled every 50 ms.
The footprint is what the memory limit and the size estimate are about: ``phys_footprint``
on macOS, anonymous and shared memory and swap on Linux. No memory limit is applied to the
solve process, so a measurement is never cut short.

The two settings alternate within each repeat, so a drift in the machine's load falls on both.
"""

from __future__ import annotations

import argparse
import functools
import json
import math
import multiprocessing
import os
import resource
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from tz_ps_ports import NetworkHandover, SolveRequest

BYTES_PER_MIB = 1024**2
FOOTPRINT_POLL_SECONDS = 0.05
SOLVE_POLL_SECONDS = 0.5
FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures"

# The expansion options each setting passes as the run's solve_params.
SETTINGS: dict[str, dict[str, object]] = {
    "off": {"assign_all_duals": False},
    "on": {"assign_all_duals": True},
}


def build_hourly_timesteps(start: str, count: int) -> list[str]:
    import pandas as pd

    return [t.strftime("%Y-%m-%dT%H:%M") for t in pd.date_range(start, periods=count, freq="h")]


def build_quickstart_1() -> dict[str, Any]:
    return {
        "timesteps": ["2026-01-01T00:00"],
        "components": [
            {"component_type": "Bus", "name": "zone_1"},
            {"component_type": "Bus", "name": "zone_2"},
            {"component_type": "Load", "name": "load_1", "bus": "zone_1", "p_set": 500},
            {"component_type": "Load", "name": "load_2", "bus": "zone_2", "p_set": 1500},
            {
                "component_type": "Generator",
                "name": "gen_1",
                "bus": "zone_1",
                "p_nom": 2000,
                "marginal_cost": 10,
                "marginal_cost_quadratic": 0.005,
            },
            {
                "component_type": "Generator",
                "name": "gen_2",
                "bus": "zone_2",
                "p_nom": 2000,
                "marginal_cost": 13,
                "marginal_cost_quadratic": 0.01,
            },
            {
                "component_type": "Line",
                "name": "line_1",
                "bus0": "zone_1",
                "bus1": "zone_2",
                "x": 0.01,
                "s_nom": 400,
            },
        ],
    }


def build_quickstart_2() -> dict[str, Any]:
    zones = ["zone_1", "zone_2", "zone_3"]
    loads = [("load_1", "zone_1", 50), ("load_2", "zone_2", 60), ("load_3", "zone_3", 300)]
    generators = [
        ("gen_A", "zone_1", 140, 7.5),
        ("gen_B", "zone_1", 285, 6),
        ("gen_C", "zone_2", 90, 14),
        ("gen_D", "zone_3", 85, 10),
    ]
    lines = [
        ("line_1", "zone_1", "zone_2", 126, 0.02),
        ("line_2", "zone_1", "zone_3", 250, 0.02),
        ("line_3", "zone_2", "zone_3", 130, 0.01),
    ]
    return {
        "timesteps": ["2026-01-01T00:00"],
        "components": [
            *({"component_type": "Bus", "name": zone, "v_nom": 11} for zone in zones),
            *(
                {"component_type": "Load", "name": name, "bus": bus, "p_set": demand}
                for name, bus, demand in loads
            ),
            *(
                {
                    "component_type": "Generator",
                    "name": name,
                    "bus": bus,
                    "p_nom": capacity,
                    "marginal_cost": cost,
                }
                for name, bus, capacity, cost in generators
            ),
            *(
                {
                    "component_type": "Line",
                    "name": name,
                    "bus0": bus0,
                    "bus1": bus1,
                    "x": reactance,
                    "r": 0.01,
                    "s_nom": rating,
                }
                for name, bus0, bus1, rating, reactance in lines
            ),
        ],
    }


def build_quickstart_3() -> dict[str, Any]:
    import pandas as pd

    # The committed series stands in for model.energy's, which needs the network.
    solar = pd.read_csv(FIXTURES / "example_3_solar.csv")["solar"].tolist()
    return {
        "timesteps": build_hourly_timesteps("2011-01-01T00:00", len(solar)),
        "components": [
            *({"component_type": "Carrier", "name": n} for n in ("grid", "solar", "battery")),
            {"component_type": "Bus", "name": "seville"},
            {"component_type": "Load", "name": "demand", "bus": "seville", "p_set": 100},
            {
                "component_type": "Generator",
                "name": "grid",
                "bus": "seville",
                "carrier": "grid",
                "p_nom": 100,
                "marginal_cost": 120,
            },
            {
                "component_type": "Generator",
                "name": "solar",
                "bus": "seville",
                "carrier": "solar",
                "capital_cost": 28380.98291969184,
                "p_nom_extendable": True,
                "p_max_pu": solar,
            },
            {
                "component_type": "StorageUnit",
                "name": "battery",
                "bus": "seville",
                "carrier": "battery",
                "capital_cost": 64587.252123665385,
                "efficiency_store": 0.9486832980505138,
                "efficiency_dispatch": 0.9486832980505138,
                "max_hours": 4,
                "p_nom_extendable": True,
            },
        ],
    }


def build_iberia(hours: int) -> dict[str, Any]:
    """The e2e seed's network (``frontend/e2e/support/seed.ts``), with its day of wind
    profile repeated to fill ``hours``."""
    day = [round(0.55 + 0.35 * math.cos(h / 24 * 2 * math.pi), 2) for h in range(24)]
    wind = [day[hour % 24] for hour in range(hours)]
    carriers = ["AC", "DC", "gas", "wind", "solar", "hydro", "nuclear", "coal"]
    generators: list[tuple[str, str, str, dict[str, object]]] = [
        ("es-wind", "ES", "wind", {"p_nom": 30_000, "marginal_cost": 0, "p_max_pu": wind}),
        ("es-solar", "ES", "solar", {"p_nom": 25_000}),
        ("es-gas", "ES", "gas", {"p_nom": 26_000, "marginal_cost": 70}),
        ("es-nuclear", "ES", "nuclear", {"p_nom": 7_100, "marginal_cost": 10}),
        ("es-hydro", "ES", "hydro", {}),
        ("es-coal", "ES", "coal", {}),
        ("pt-wind", "PT", "wind", {"p_nom": 5_600}),
        ("pt-solar", "PT", "solar", {}),
        ("pt-hydro", "PT", "hydro", {"p_nom": 7_200}),
        ("pt-gas", "PT", "gas", {}),
        ("fr-nuclear", "FR", "nuclear", {"p_nom": 61_000, "marginal_cost": 12}),
        ("fr-gas", "FR", "gas", {}),
    ]
    return {
        "timesteps": build_hourly_timesteps("2030-01-01T00:00", hours),
        "components": [
            *({"component_type": "Carrier", "name": name} for name in carriers),
            *(
                {"component_type": "Bus", "name": name, "v_nom": 400, "carrier": "AC"}
                for name in ("ES", "PT", "FR")
            ),
            *(
                {
                    "component_type": "Generator",
                    "name": name,
                    "bus": bus,
                    "carrier": carrier,
                    **attributes,
                }
                for name, bus, carrier, attributes in generators
            ),
            {"component_type": "Load", "name": "es-load", "bus": "ES", "p_set": 30_000},
            {"component_type": "Load", "name": "pt-load", "bus": "PT", "p_set": 6_000},
            {"component_type": "Load", "name": "fr-load", "bus": "FR"},
            {
                "component_type": "Line",
                "name": "es-pt",
                "bus0": "ES",
                "bus1": "PT",
                "x": 0.1,
                "r": 0.01,
                "s_nom": 3_000,
            },
            {
                "component_type": "Link",
                "name": "es-fr",
                "bus0": "ES",
                "bus1": "FR",
                "bus2": "PT",
                "carrier": "DC",
                "p_nom": 2_800,
            },
        ],
    }


def build_scigrid_de() -> dict[str, Any]:
    """PyPSA's bundled SciGrid-DE (585 buses, 1,423 generators, 24 hours), read through the
    conductor's file import."""
    import pypsa

    from tz_ps_conductor import Network

    with tempfile.TemporaryDirectory(prefix="scigrid-de-") as scratch:
        path = Path(scratch) / "scigrid_de.nc"
        pypsa.examples.scigrid_de().export_to_netcdf(path)
        model = Network.load_network_file("PyPSA", path, name="scigrid-de").model
    return model.model_dump(mode="json", exclude={"name", "framework_name"})


CASES: dict[str, Callable[[], dict[str, Any]]] = {
    "quickstart-1": build_quickstart_1,
    "quickstart-2": build_quickstart_2,
    "quickstart-3": build_quickstart_3,
    "iberia-day": functools.partial(build_iberia, 24),
    "iberia-year": functools.partial(build_iberia, 8760),
    "scigrid-de": build_scigrid_de,
}


def build_default_memory_limits() -> Any:
    """The limits a machine with no config document gets, not the reader's own config."""
    from tz_ps_durable_runner import DurableConfig

    from tz_ps_conductor.compute_config import ComputeConfig
    from tz_ps_conductor.visible_memory import read_visible_memory_bytes

    return ComputeConfig().calculate_memory_limits(
        DurableConfig().worker_concurrency, read_visible_memory_bytes()
    )


def build_prepared_solve(root: Path, record: Any, directory: Path, log: Any) -> Any:
    """The solve process's own preparation, with a folder for an object store in place of
    the warehouse's."""
    import tz_ps_solver_pypsa.solve  # noqa: F401
    from tz_ps_local_objectstore import LocalObjectStore
    from tz_ps_ports import SolverDependencies, SolveRequest
    from tz_ps_runner import PreparedSolve
    from tz_ps_solver_pypsa import PyPSASolver

    store = LocalObjectStore(root)
    dependencies = SolverDependencies(
        store, build_default_memory_limits().build_limits_in(directory), SOLVE_POLL_SECONDS
    )
    return PreparedSolve(
        PyPSASolver(dependencies), SolveRequest.build_from_record(record, store, log)
    )


def calculate_peak_rss_bytes() -> int:
    peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    return peak if sys.platform == "darwin" else peak * 1024


def watch_footprint(until_done: threading.Thread) -> int:
    from tz_ps_runner.memory_limit import read_footprint

    peak = 0
    while until_done.is_alive():
        for child in multiprocessing.active_children():
            try:
                peak = max(peak, read_footprint(child.pid or 0))
            except OSError:
                continue
        time.sleep(FOOTPRINT_POLL_SECONDS)
    return peak


def measure_one(case: str, setting: str) -> dict[str, Any]:
    import tz_ps_pypsa  # noqa: F401
    from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
    from tz_ps_local_objectstore import LocalObjectStore
    from tz_ps_models import NetworkModel, ObjectKey
    from tz_ps_ports import NetworkHandover, SolveRequest
    from tz_ps_runner import LocalProcessSolver, SolveProcessSettings
    from tz_ps_solver_pypsa._size_estimate import calculate_estimated_solve_bytes
    from tz_ps_testing.input_handover import write_input_handover

    model = NetworkModel.model_validate({"name": case, "framework_name": "PyPSA", **CASES[case]()})
    estimate = calculate_estimated_solve_bytes(build_pypsa_network(model))
    with tempfile.TemporaryDirectory(prefix="duals-memory-") as scratch:
        root = Path(scratch) / "store"
        store = LocalObjectStore(root)
        source = NetworkHandover(
            store, topology=ObjectKey("in/topology.json"), series=ObjectKey("in/series.parquet")
        )
        write_input_handover(source, model)
        target = NetworkHandover(
            store,
            topology=ObjectKey("out/topology.json"),
            series=ObjectKey("out/series.parquet"),
            run_values=ObjectKey("out/run_values.parquet"),
        )
        settings = SolveProcessSettings(
            functools.partial(build_prepared_solve, root),
            Path(scratch) / "work",
            None,
            SOLVE_POLL_SECONDS,
        )
        solver = LocalProcessSolver(_Unused(), settings)
        request = SolveRequest(
            "measure", dict(SETTINGS[setting]), source, target, method="optimize"
        )
        outcome: dict[str, Any] = {}
        load_before = os.getloadavg()[0]
        started = time.monotonic()
        thread = threading.Thread(target=_solve_into, args=(solver, request, outcome))
        thread.start()
        footprint = watch_footprint(thread)
        thread.join()
        seconds = time.monotonic() - started
    return {
        "case": case,
        "setting": setting,
        "ok": "error" not in outcome,
        "error": outcome.get("error"),
        "peak_rss_bytes": calculate_peak_rss_bytes(),
        "peak_footprint_bytes": footprint,
        "estimate_bytes": estimate,
        "solve_limit_bytes": build_default_memory_limits().solve_memory_limit_bytes,
        "seconds": round(seconds, 2),
        "load_before": round(load_before, 2),
        "load_after": round(os.getloadavg()[0], 2),
    }


class _Unused:
    framework = "pypsa"

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve runs in the solve process")


def _solve_into(solver: Any, request: Any, outcome: dict[str, Any]) -> None:
    try:
        solver.solve(request)
    except Exception as error:  # noqa: BLE001
        outcome["error"] = f"{type(error).__name__}: {error}"


def run_in_a_process(case: str, setting: str) -> dict[str, Any]:
    done = subprocess.run(
        [sys.executable, __file__, "--one", case, setting],
        capture_output=True,
        text=True,
        check=False,
    )
    if done.returncode != 0:
        print(done.stderr, file=sys.stderr)
        raise SystemExit(f"measuring {case} ({setting}) exited with {done.returncode}")
    result: dict[str, Any] = json.loads(done.stdout.strip().splitlines()[-1])
    return result


def summarise(runs: Sequence[dict[str, Any]], key: str) -> tuple[float, float, float]:
    values = [run[key] for run in runs]
    return statistics.median(values), min(values), max(values)


def build_table(results: Sequence[dict[str, Any]], cases: Sequence[str]) -> str:
    lines = [
        "| Network | Setting | Peak RSS MiB (median, min-max) | Peak footprint MiB | "
        "Estimate MiB | Estimate error | Solve s | Load avg | Failed runs |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for case in cases:
        for setting in SETTINGS:
            runs = [r for r in results if r["case"] == case and r["setting"] == setting]
            if not runs:
                continue
            failed = sum(1 for r in runs if not r["ok"])
            runs = [r for r in runs if r["ok"]]
            if not runs:
                lines.append(f"| {case} | {setting} |{' n/a |' * 6} {failed}/{failed} |")
                continue
            total = len(runs) + failed
            rss, rss_low, rss_high = summarise(runs, "peak_rss_bytes")
            footprint, _, _ = summarise(runs, "peak_footprint_bytes")
            seconds, _, _ = summarise(runs, "seconds")
            estimate = runs[0]["estimate_bytes"]
            loads = [load for r in runs for load in (r["load_before"], r["load_after"])]
            error = f"{estimate / footprint - 1:+.1%}" if footprint else "n/a"
            lines.append(
                f"| {case} | {setting} | {rss / BYTES_PER_MIB:,.0f} "
                f"({rss_low / BYTES_PER_MIB:,.0f}-{rss_high / BYTES_PER_MIB:,.0f}) "
                f"| {footprint / BYTES_PER_MIB:,.0f} | {estimate / BYTES_PER_MIB:,.0f} "
                f"| {error} | {seconds:.1f} "
                f"| {min(loads):.1f}-{max(loads):.1f} | {failed}/{total} |"
            )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--one", nargs=2, metavar=("CASE", "SETTING"))
    parser.add_argument("--repeats", type=int, default=3)
    parser.add_argument("--cases", default=",".join(CASES))
    parser.add_argument("--out", type=Path)
    arguments = parser.parse_args()
    if arguments.one:
        print(json.dumps(measure_one(*arguments.one)))
        return
    cases = arguments.cases.split(",")
    unknown = [case for case in cases if case not in CASES]
    if unknown:
        parser.error(f"unknown cases {unknown}; choose from {list(CASES)}")
    results: list[dict[str, Any]] = []
    for repeat in range(arguments.repeats):
        for case in cases:
            order = list(SETTINGS) if repeat % 2 == 0 else list(reversed(SETTINGS))
            for setting in order:
                result = run_in_a_process(case, setting)
                results.append(result)
                if arguments.out:
                    with arguments.out.open("a") as handle:
                        handle.write(json.dumps(result) + "\n")
                print(json.dumps(result), file=sys.stderr, flush=True)
    print(build_table(results, cases))


if __name__ == "__main__":
    main()
