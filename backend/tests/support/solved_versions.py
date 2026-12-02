"""A solved version authored straight through the warehouse, with no solve run.

The output parquet is written by DuckDB, so a memory test can author millions of output
values without making a Python float for each.
"""

from __future__ import annotations

from collections.abc import Sequence

from tz_ps_datawarehouse import SolveResult
from tz_ps_duckdb_filesystem import PARQUET_COPY_OPTIONS, SERIES_URL, StoredObjectFileSystem
from tz_ps_models import NetworkKey, ObjectKey, RunAttempt, VersionInfo
from tz_ps_ports import NetworkHandover
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_conductor.dependencies import get_warehouse


def write_solved_version(
    key: NetworkKey,
    generator_names: Sequence[str],
    timesteps: Sequence[str],
    value: float,
    *,
    attribute: str = "p",
    scalar_attributes: Sequence[str] = (),
    metadata: dict[str, float] | None = None,
) -> VersionInfo:
    """Solves ``key``'s current version: each generator's ``attribute`` holds ``value`` at
    every timestep, and each of ``scalar_attributes`` holds it at the first timestep alone.
    """
    import duckdb

    networks = get_warehouse().networks
    handover = NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey("handover/job-1/0/output/topology.json"),
        series=ObjectKey("handover/job-1/0/output/series.parquet"),
    )
    write_solved_handover(handover, timesteps=tuple(timesteps), metadata=metadata)
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=handover.series))
        connection.execute("CREATE TABLE names (component_name VARCHAR)")
        connection.executemany(
            "INSERT INTO names VALUES (?)", [(name,) for name in generator_names]
        )
        connection.execute("CREATE TABLE scalars (attribute VARCHAR)")
        if scalar_attributes:
            connection.executemany(
                "INSERT INTO scalars VALUES (?)", [(name,) for name in scalar_attributes]
            )
        connection.execute(
            f"""COPY (
                SELECT 'Generator' AS component_type, names.component_name,
                       ? AS attribute, CAST(steps.range AS INTEGER) AS timestep_index,
                       CAST(? AS DOUBLE) AS value
                FROM names CROSS JOIN range(?) AS steps
                UNION ALL
                SELECT 'Generator', names.component_name, scalars.attribute, 0,
                       CAST(? AS DOUBLE)
                FROM names CROSS JOIN scalars
            ) TO '{SERIES_URL}' ({PARQUET_COPY_OPTIONS})""",
            [attribute, value, len(timesteps), value],
        )
    return networks.update(
        key,
        SolveResult(
            # An attempt that has authored a version authors no second one, so each
            # network takes its own.
            RunAttempt(run_id=f"run-{key.name}", attempt_id=f"job-{key.name}"),
            handover,
        ),
        "results",
        parent_version_id=networks.get_record(key).version.version_id,
    )
