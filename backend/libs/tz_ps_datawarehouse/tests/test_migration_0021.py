"""Revision 0021 names the workflow run of a solve."""

from __future__ import annotations

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.run_store import RunRequest
from tz_ps_models import HandoverInput, HandoverKeys, HandoverTarget, ObjectKey

_REVISION_BEFORE_THE_LINK = "0020"

_RUN = "run-before"

_LINKED = "run-linked"


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0020(database_url: str) -> None:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_LINK)
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
                "input_series_key, target_kind, target_topology_key, target_series_key, "
                "solve_params_json, method, created_at) VALUES (:run_id, 'handover', 'pypsa', "
                "'in/topology.json', 'in/series.parquet', 'handover', 'out/topology.json', "
                "'out/series.parquet', '{}', 'optimize', '2020-01-01T00:00:00+00:00')"
            ),
            {"run_id": _RUN},
        )


def test_a_run_from_before_the_link_names_no_workflow_run(database_url: str) -> None:
    _insert_run_at_0020(database_url)

    store = SqliteRunStore(database_url)

    assert store.get(_RUN).workflow_run_id is None


def test_the_downgrade_removes_the_link_and_keeps_the_runs(database_url: str) -> None:
    # Arrange
    _insert_run_at_0020(database_url)
    store = SqliteRunStore(database_url)
    linked = RunRequest(
        input=HandoverInput(framework="pypsa", keys=_build_keys("workflow-run/wf-1/load")),
        target=HandoverTarget(keys=_build_keys("workflow-run/wf-1/solve")),
        method="optimize",
        workflow_run_id="wf-1",
    )
    created = store.submit(linked).run_id

    # Act
    command.downgrade(_configuration(database_url), _REVISION_BEFORE_THE_LINK)

    # Assert
    columns = inspect(create_engine(database_url)).get_columns("runs")
    assert "workflow_run_id" not in {column["name"] for column in columns}
    with create_engine(database_url).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert sorted(run_ids) == sorted([_RUN, created])
