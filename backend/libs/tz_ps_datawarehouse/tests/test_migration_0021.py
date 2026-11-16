"""Revision 0021 names the workflow run of a solve."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_datawarehouse.run_store import RunRequest
from tz_ps_models import HandoverInput, HandoverKeys, HandoverTarget, ObjectKey

_REVISION_BEFORE_THE_LINK = "0020"

_SOLVE = "solve-before"

_NETWORK_RUN = "network-run-before"


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


_HANDOVER_REQUEST = RunRequest(
    input=HandoverInput(framework="pypsa", keys=_build_keys("workflow-run/wf-1/load")),
    target=HandoverTarget(keys=_build_keys("workflow-run/wf-1/solve")),
    method="optimize",
)


def _configuration(database_url: str) -> Config:
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    return configuration


def _insert_run_at_0020(
    database_url: str,
    run_id: str,
    *,
    idempotency_key: str | None,
    input_kind: str = "handover",
    target_kind: str = "handover",
) -> None:
    with create_engine(database_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO runs (run_id, input_kind, input_framework, input_topology_key, "
                "input_series_key, target_kind, target_topology_key, target_series_key, "
                "network_project, network_name, network_version_id, idempotency_key, "
                "solve_params_json, method, created_at) VALUES (:run_id, :input_kind, 'pypsa', "
                "'in/topology.json', 'in/series.parquet', :target_kind, 'out/topology.json', "
                "'out/series.parquet', 'Demo', 'one-bus', 'v1', :key, '{}', 'optimize', "
                "'2020-01-01T00:00:00+00:00')"
            ),
            {
                "run_id": run_id,
                "input_kind": input_kind,
                "target_kind": target_kind,
                "key": idempotency_key,
            },
        )


@pytest.fixture
def at_0020(database_url: str) -> str:
    command.upgrade(_configuration(database_url), _REVISION_BEFORE_THE_LINK)
    return database_url


def _read_workflow_run_id(database_url: str, run_id: str) -> str | None:
    store = SqliteRunStore(database_url)
    return store.get(run_id).workflow_run_id


def test_a_solve_from_before_the_link_is_named_by_its_idempotency_key(at_0020: str) -> None:
    _insert_run_at_0020(at_0020, _SOLVE, idempotency_key="workflow:wf-1:solve")

    assert _read_workflow_run_id(at_0020, _SOLVE) == "wf-1"


def test_a_step_key_that_holds_a_colon_still_names_the_run(at_0020: str) -> None:
    _insert_run_at_0020(at_0020, _SOLVE, idempotency_key="workflow:wf-1:loop/1:solve")

    assert _read_workflow_run_id(at_0020, _SOLVE) == "wf-1"


def test_a_solve_with_no_idempotency_key_names_no_workflow_run(at_0020: str) -> None:
    _insert_run_at_0020(at_0020, _SOLVE, idempotency_key=None)

    assert _read_workflow_run_id(at_0020, _SOLVE) is None


def test_a_network_run_with_a_forged_key_names_no_workflow_run(at_0020: str) -> None:
    """A client can send any idempotency key, so the kinds must say it was a workflow
    solve. ``POST /runs`` always writes a stored version into a new version."""
    _insert_run_at_0020(
        at_0020,
        _NETWORK_RUN,
        idempotency_key="workflow:wf-1:solve",
        input_kind="stored-version",
        target_kind="new-version",
    )

    assert _read_workflow_run_id(at_0020, _NETWORK_RUN) is None


def test_a_key_that_names_no_run_after_the_prefix_names_no_workflow_run(at_0020: str) -> None:
    _insert_run_at_0020(at_0020, _SOLVE, idempotency_key="workflow::solve")

    assert _read_workflow_run_id(at_0020, _SOLVE) is None


def test_the_downgrade_removes_the_link_and_keeps_the_runs(at_0020: str) -> None:
    # Arrange
    _insert_run_at_0020(at_0020, _SOLVE, idempotency_key="workflow:wf-1:solve")
    store = SqliteRunStore(at_0020)
    created = store.submit(_HANDOVER_REQUEST, workflow_run_id="wf-2").run_id

    # Act
    command.downgrade(_configuration(at_0020), _REVISION_BEFORE_THE_LINK)

    # Assert
    columns = inspect(create_engine(at_0020)).get_columns("runs")
    assert "workflow_run_id" not in {column["name"] for column in columns}
    with create_engine(at_0020).connect() as connection:
        run_ids = connection.execute(text("SELECT run_id FROM runs")).scalars().all()
    assert sorted(run_ids) == sorted([_SOLVE, created])
