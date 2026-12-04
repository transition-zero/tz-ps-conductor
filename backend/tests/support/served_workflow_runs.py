"""Reads of a workflow run against a `tz-ps-conductor serve` process, shared by the restart
tests of each milestone."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any

import httpx
from tz_ps_datawarehouse import StorageConfig, WarehouseDependencies, build_persistence
from tz_ps_models import StepStatus, WorkflowRunStatus

from tests.acceptance.support.server import ConductorServer, build_server_client
from tz_ps_conductor.dependencies import build_object_store

LIVE_STATUSES = ("queued", "running")


@contextmanager
def build_client(server: ConductorServer) -> Iterator[httpx.Client]:
    with build_server_client(f"{server.url}api") as client:
        yield client


def post(client: httpx.Client, path: str, body: Mapping[str, Any]) -> Any:
    answered = client.post(path, json=dict(body))
    assert answered.status_code in (200, 201, 202), answered.text
    return answered.json()


def start_run(client: httpx.Client, project: str, workflow: str, network: str) -> str:
    started = post(
        client,
        f"/projects/{project}/workflows/{workflow}/runs",
        {"values": {"base": {"project": project, "name": network}}},
    )
    run_id: str = started["id"]
    return run_id


def read_steps(client: httpx.Client, run_id: str) -> dict[str, dict[str, Any]]:
    answered = client.get(f"/workflow-runs/{run_id}/steps", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return {step["step_key"]: step for step in answered.json()["items"]}


def read_status(client: httpx.Client, run_id: str) -> str:
    answered = client.get(f"/workflow-runs/{run_id}")
    assert answered.status_code == 200, answered.text
    status: str = answered.json()["status"]
    return status


def count_runs(client: httpx.Client) -> int:
    answered = client.get("/runs", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return int(answered.json()["total"])


def read_the_stopped_run(
    storage: Mapping[str, object], run_id: str
) -> tuple[WorkflowRunStatus, dict[str, StepStatus]]:
    """Reads the storage with no server running. The connections close again, because a
    PostgreSQL warehouse opens a pool and a loop thread that nothing else here ends."""
    settings = StorageConfig.model_validate(dict(storage))
    persistence = build_persistence(
        WarehouseDependencies(storage=settings, object_store=build_object_store(settings))
    )
    try:
        store = persistence.workflow_run_store
        steps = {step.step_key: step.status for step in store.list_steps(run_id)}
        return store.get(run_id).status, steps
    finally:
        persistence.stop()
