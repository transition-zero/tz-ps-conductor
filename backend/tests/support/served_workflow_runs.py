"""Reads of a workflow run against a `tz-ps-conductor serve` process, shared by the restart
tests of each milestone."""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from typing import Any

import httpx2
from tz_ps_datawarehouse import (
    DurableRunStore,
    Persistence,
    StorageConfig,
    WarehouseDependencies,
    build_persistence,
)
from tz_ps_models import StepStatus, WorkflowRunStatus

from tests.acceptance.support.server import ConductorServer, build_server_client
from tz_ps_conductor.dependencies import build_object_store

LIVE_STATUSES = ("queued", "running")

# The stop can catch a solve job already running in the process. The first server then keeps
# its heartbeat, and the second takes its work over only once the heartbeat is this old. The
# default of 300 seconds outlasts every wait of a restart test.
SHORT_TAKEOVER: Mapping[str, object] = {"durable": {"takeover_seconds": 20.0}}


@contextmanager
def build_client(server: ConductorServer) -> Iterator[httpx2.Client]:
    with build_server_client(f"{server.url}api") as client:
        yield client


def post(client: httpx2.Client, path: str, body: Mapping[str, Any]) -> Any:
    answered = client.post(path, json=dict(body))
    assert answered.status_code in (200, 201, 202), answered.text
    return answered.json()


def start_run(client: httpx2.Client, project: str, workflow: str, network: str) -> str:
    started = post(
        client,
        f"/projects/{project}/workflows/{workflow}/runs",
        {"values": {"base": {"project": project, "name": network}}},
    )
    run_id: str = started["id"]
    return run_id


def read_steps(client: httpx2.Client, run_id: str) -> dict[str, dict[str, Any]]:
    answered = client.get(f"/workflow-runs/{run_id}/steps", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return {step["step_key"]: step for step in answered.json()["items"]}


def read_status(client: httpx2.Client, run_id: str) -> str:
    answered = client.get(f"/workflow-runs/{run_id}")
    assert answered.status_code == 200, answered.text
    status: str = answered.json()["status"]
    return status


def count_runs(client: httpx2.Client) -> int:
    answered = client.get("/runs", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return int(answered.json()["total"])


@contextmanager
def opened_storage(storage: Mapping[str, object]) -> Iterator[Persistence]:
    """Opens the storage with no server running. The connections close again, because a
    PostgreSQL warehouse opens a pool and a loop thread that nothing else here ends."""
    settings = StorageConfig.model_validate(dict(storage))
    persistence = build_persistence(
        WarehouseDependencies(storage=settings, object_store=build_object_store(settings))
    )
    try:
        yield persistence
    finally:
        persistence.stop()


def read_the_stopped_run(
    storage: Mapping[str, object], run_id: str
) -> tuple[WorkflowRunStatus, dict[str, StepStatus]]:
    with opened_storage(storage) as persistence:
        store = persistence.workflow_run_store
        steps = {step.step_key: step.status for step in store.list_steps(run_id)}
        return store.get(run_id).status, steps


def count_the_jobs_by_step(
    storage: Mapping[str, object], run_id: str, step_keys: Sequence[str]
) -> dict[str, int]:
    """One entry for each step key: the jobs of the network run that the step submitted."""
    with opened_storage(storage) as persistence:
        store = persistence.run_store
        return {
            key: len(store.list_jobs(_find_the_network_run(store, run_id, key)))
            for key in step_keys
        }


def _find_the_network_run(store: DurableRunStore, run_id: str, step_key: str) -> str:
    key = f"workflow:{run_id}:{step_key}"
    found = store.find_run_by_idempotency_key(key)
    assert found is not None, key
    return found.run_id
