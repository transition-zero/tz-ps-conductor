"""A handover run recorded before a target named its run values.

The column list below is the one the ``runs`` table had at that revision, so no shipped
code can write this row.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import Connection, create_engine, text
from tz_ps_models import HandoverKeys
from tz_ps_testing.run_store_revisions import migrate_run_store_to

_REVISION_BEFORE_RUN_VALUES = "0024"


@dataclass(frozen=True)
class HandoverRunBeforeRunValues:
    run_id: str
    job_id: str
    framework: str
    input_keys: HandoverKeys
    target_keys: HandoverKeys
    created_at: str


def write_handover_run_before_run_values(
    database_url: str, run: HandoverRunBeforeRunValues
) -> None:
    engine = create_engine(database_url)
    try:
        migrate_run_store_to(engine, _REVISION_BEFORE_RUN_VALUES)
        with engine.begin() as connection:
            _create_run(connection, run)
            _create_job(connection, run)
    finally:
        engine.dispose()


def _create_run(connection: Connection, run: HandoverRunBeforeRunValues) -> None:
    connection.execute(
        text(
            "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
            "input_series_key, target_kind, target_topology_key, target_series_key, "
            "solve_params_json, created_at, method) VALUES (:run_id, 'handover', "
            ":framework, :input_topology, :input_series, 'handover', :target_topology, "
            ":target_series, '{}', :created_at, 'optimize')"
        ),
        {
            "run_id": run.run_id,
            "framework": run.framework,
            "input_topology": run.input_keys.topology,
            "input_series": run.input_keys.series,
            "target_topology": run.target_keys.topology,
            "target_series": run.target_keys.series,
            "created_at": run.created_at,
        },
    )


def _create_job(connection: Connection, run: HandoverRunBeforeRunValues) -> None:
    connection.execute(
        text(
            "INSERT INTO jobs (job_id, run_id, status, created_at) "
            "VALUES (:job_id, :run_id, 'submitted', :created_at)"
        ),
        {"job_id": run.job_id, "run_id": run.run_id, "created_at": run.created_at},
    )
