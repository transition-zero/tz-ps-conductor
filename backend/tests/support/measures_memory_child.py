"""Write the PyPSA measures of a synthetic solved version and print how far the RSS rose.

Usage: ``measures_memory_child.py <root> <timestep count> <measures memory limit bytes>
[<measure>,...]``, every measure when none is named. It prints one JSON object:
``rss_before``, ``rss_peak``, ``values_held`` and ``run_value_rows``.
"""

from __future__ import annotations

import gc
import json
import sys
from pathlib import Path

from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, RUN_VALUES_URL, SERIES_URL
from tz_ps_local_objectstore import LocalObjectStore
from tz_ps_models import NetworkModel, ObjectKey
from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveLimits
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.measures import MEASURES
from tz_ps_runner.memory_limit import limit_memory
from tz_ps_solver_pypsa.solve import write_measures_of_solved
from tz_ps_solver_support import open_connection
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.rss_growth import PeakRssSampler

from tz_ps_conductor.compute_config import ComputeConfig

BUS_COUNT = 100

GENERATOR_COUNT = 1_000

SERIES_PER_TIMESTEP = 2 * GENERATOR_COUNT + 2 * BUS_COUNT + 2 * (BUS_COUNT - 1)
"""Each generator's ``p`` and ``p_max_pu``, each load's ``p``, each bus's
``marginal_price``, and each line's ``p0`` and ``p1``. No measure reads ``p_max_pu``."""

_WARM_UP_TIMESTEPS = 2

_SERIES_QUERY = """
SELECT component_type, component_name, attribute, timestep::INTEGER AS timestep_index,
    random() * 100 AS value
FROM (
    SELECT 'Generator' AS component_type, 'gen_' || held AS component_name, attribute
    FROM range({generators}) AS generators(held), (VALUES ('p'), ('p_max_pu')) AS a(attribute)
    UNION ALL
    SELECT 'Load', 'load_' || held, 'p' FROM range({buses}) AS loads(held)
    UNION ALL
    SELECT 'Bus', 'bus_' || held, 'marginal_price' FROM range({buses}) AS buses(held)
    UNION ALL
    SELECT 'Line', 'line_' || held, attribute
    FROM range({lines}) AS lines(held), (VALUES ('p0'), ('p1')) AS a(attribute)
), range({timesteps}) AS timesteps(timestep)
"""


def _build_model(timestep_count: int) -> NetworkModel:
    buses = [{"component_type": "Bus", "name": f"bus_{held}"} for held in range(BUS_COUNT)]
    loads = [
        {"component_type": "Load", "name": f"load_{held}", "bus": f"bus_{held}", "p_set": 1.0}
        for held in range(BUS_COUNT)
    ]
    generators = [
        {
            "component_type": "Generator",
            "name": f"gen_{held}",
            "bus": f"bus_{held % BUS_COUNT}",
            "p_nom": 10.0,
            "marginal_cost": 1.0,
        }
        for held in range(GENERATOR_COUNT)
    ]
    lines = [
        {
            "component_type": "Line",
            "name": f"line_{held}",
            "bus0": f"bus_{held}",
            "bus1": f"bus_{held + 1}",
            "x": 0.1,
            "s_nom": 10.0,
        }
        for held in range(BUS_COUNT - 1)
    ]
    return NetworkModel.model_validate(
        {
            "name": "measured",
            "framework_name": FRAMEWORK_NAME,
            "timesteps": [f"t{position}" for position in range(timestep_count)],
            "snapshot_weightings": {
                "objective": [3.0] * timestep_count,
                "generators": [3.0] * timestep_count,
            },
            "components": [*buses, *loads, *generators, *lines],
        }
    )


def _write_version(store: LocalObjectStore, name: str, timestep_count: int) -> NetworkHandover:
    """The series are made inside DuckDB, so no number becomes a Python object here."""
    handover = NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
        run_values=ObjectKey(f"{name}/run_values.parquet"),
    )
    write_input_handover(handover, _build_model(timestep_count))
    query = _SERIES_QUERY.format(
        generators=GENERATOR_COUNT,
        buses=BUS_COUNT,
        lines=BUS_COUNT - 1,
        timesteps=timestep_count,
    )
    with open_connection(handover, None) as connection:
        connection.execute(f"COPY ({query}) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})")
    return handover


def _write_measures(
    handover: NetworkHandover, limits: SolveLimits, measures: frozenset[str]
) -> None:
    write_measures_of_solved(MeasuresRequest("measured", measures, handover), limits)


def _read_run_value_row_count(handover: NetworkHandover) -> int:
    with open_connection(handover, None) as connection:
        query = f"SELECT count(*) FROM read_parquet('{RUN_VALUES_URL}')"
        found = connection.execute(query).fetchone()
    assert found is not None
    return int(found[0])


def _build_limits(root: Path, limit_bytes: int) -> SolveLimits:
    """The limits a deployment that sets ``compute.measures_memory_limit_bytes`` gives."""
    config = ComputeConfig(measures_memory_limit_bytes=limit_bytes)
    memory_limits = config.calculate_memory_limits(1, 2 * limit_bytes)
    return memory_limits.build_measures_limits_in(root / "spill")


def main(root: Path, timestep_count: int, limit_bytes: int, measures: frozenset[str]) -> None:
    """The warm-up write pays once for the imports, PyPSA's statistics and DuckDB. The limit
    then applies, as a measures process applies it before its write."""
    store = LocalObjectStore(root / "objects")
    limits = _build_limits(root, limit_bytes)
    _write_measures(_write_version(store, "warm_up", _WARM_UP_TIMESTEPS), limits, measures)
    measured = _write_version(store, "measured", timestep_count)
    gc.collect()
    limit_memory(limit_bytes)
    sampler = PeakRssSampler()
    rss_before = sampler.read_rss()
    sampler.start()
    _write_measures(measured, limits, measures)
    rss_peak = sampler.stop()
    print(
        json.dumps(
            {
                "rss_before": rss_before,
                "rss_peak": rss_peak,
                "values_held": SERIES_PER_TIMESTEP * timestep_count,
                "run_value_rows": _read_run_value_row_count(measured),
            }
        )
    )


def _parse_measures(arguments: list[str]) -> frozenset[str]:
    if arguments:
        return frozenset(arguments[0].split(","))
    return frozenset(measure.name for measure in MEASURES)


if __name__ == "__main__":
    main(Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), _parse_measures(sys.argv[4:]))
