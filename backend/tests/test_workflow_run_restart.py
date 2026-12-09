"""A workflow run continues after the service restarts, and repeats no step that ended.

The test runs `tz-ps-conductor serve` in a child process, stops it while pass 3 solves, and
starts it again on the same storage.

The design also asks for a stop after the save step ends and before the run ends. The save
is the last step, so that window is a few milliseconds wide and the HTTP API offers no hold
on it. A test of it needs a workflow with work after the save, which the proving workflow
has not.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final

import httpx2
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import (
    DurableRunStore,
    Persistence,
    StorageConfig,
    WarehouseDependencies,
    build_persistence,
)
from tz_ps_http.workflow_forms import build_workflow_form
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import (
    PROVING_BASE_MW,
    PROVING_FIRST_GAS_MW,
    PROVING_GAS_PRICE,
    PROVING_HOURS,
    PROVING_PEAK_HOUR,
    PROVING_PEAK_MW,
    build_raise_gas_workflow,
)

from tests.acceptance.support.server import (
    ConductorServer,
    build_server_client,
    start_server,
)
from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import build_object_store

pytestmark = pytest.mark.slow

_PROJECT: Final = "Demo"

_NETWORK: Final = "short-of-supply"

_WORKFLOW: Final = "raise-gas"

_PASS_THAT_IS_STOPPED: Final = 3

_EARLIER_PASSES: Final = (1, 2)

# The stop can catch pass 3's solve job already running in the process. The first server
# then keeps its heartbeat, and the second takes its work over only once the heartbeat is
# this old. The default of 300 seconds outlasts every wait in this test.
_SHORT_TAKEOVER: Final = {"durable": {"takeover_seconds": 20.0}}


@pytest.fixture
def storage(tmp_path: Path, versioned_storage: dict[str, object]) -> Mapping[str, object]:
    """A versioned warehouse, so the one version the save writes can be counted. The
    settings stay a mapping: on PostgreSQL they carry the warehouse URL under ``url``."""
    return {"root_path": str(tmp_path), **versioned_storage}


@contextmanager
def _build_client(server: ConductorServer) -> Iterator[httpx2.Client]:
    with build_server_client(f"{server.url}api") as client:
        yield client


def _post(client: httpx2.Client, path: str, body: Mapping[str, Any]) -> Any:
    answered = client.post(path, json=dict(body))
    assert answered.status_code in (200, 201, 202), answered.text
    return answered.json()


def _create_the_proving_network(client: httpx2.Client) -> None:
    """The network of the milestone 1 workflow: gas short of the peak load, so the loop
    raises it over several passes."""
    _post(client, "/projects", {"name": _PROJECT})
    networks = f"/projects/{_PROJECT}/networks"
    timesteps = [f"2030-01-01T{hour:02d}:00" for hour in range(PROVING_HOURS)]
    _post(
        client,
        networks,
        {"name": _NETWORK, "framework": tz_ps_pypsa.FRAMEWORK_NAME, "timesteps": timesteps},
    )
    components = f"{networks}/{_NETWORK}/components"
    _post(client, f"{components}/buses", {"component_type": "Bus", "name": "bus"})
    _post(client, f"{components}/loads", {"component_type": "Load", "name": "demand", "bus": "bus"})
    _patch_the_load_series(client, networks)
    _post(
        client,
        f"{components}/generators",
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "bus",
            "p_nom": PROVING_FIRST_GAS_MW,
            "marginal_cost": PROVING_GAS_PRICE,
        },
    )


def _patch_the_load_series(client: httpx2.Client, networks: str) -> None:
    """A component body carries no series; a series travels in the network's series PATCH."""
    peak = PROVING_PEAK_MW - PROVING_BASE_MW
    load = [PROVING_BASE_MW + peak * (hour == PROVING_PEAK_HOUR) for hour in range(PROVING_HOURS)]
    answered = client.patch(
        f"{networks}/{_NETWORK}/series", json={"loads": {"p_set": {"demand": load}}}
    )
    assert answered.status_code in (200, 201), answered.text


def _store_the_workflow(client: httpx2.Client) -> None:
    form = build_workflow_form(build_raise_gas_workflow()._graph).model_dump(mode="json")
    _post(client, f"/projects/{_PROJECT}/workflows", {"title": "Raise gas", "workflow": form})


def _start_the_run(client: httpx2.Client) -> str:
    started = _post(
        client,
        f"/projects/{_PROJECT}/workflows/{_WORKFLOW}/runs",
        {"values": {"base": {"project": _PROJECT, "name": _NETWORK}}},
    )
    run_id: str = started["id"]
    return run_id


def _read_steps(client: httpx2.Client, run_id: str) -> dict[str, dict[str, Any]]:
    answered = client.get(f"/workflow-runs/{run_id}/steps", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return {step["step_key"]: step for step in answered.json()["items"]}


def _read_status(client: httpx2.Client, run_id: str) -> str:
    answered = client.get(f"/workflow-runs/{run_id}")
    assert answered.status_code == 200, answered.text
    status: str = answered.json()["status"]
    return status


def _build_solve_key(number: int) -> str:
    return f"raise-loop/{number}/solve"


def _count_versions(client: httpx2.Client) -> int:
    answered = client.get(f"/projects/{_PROJECT}/networks/{_NETWORK}/versions")
    assert answered.status_code == 200, answered.text
    return len(answered.json()["items"])


@contextmanager
def _opened_storage(storage: Mapping[str, object]) -> Iterator[Persistence]:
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


def _read_the_stopped_run(
    storage: Mapping[str, object], run_id: str
) -> tuple[WorkflowRunStatus, dict[str, StepStatus]]:
    with _opened_storage(storage) as persistence:
        store = persistence.workflow_run_store
        steps = {step.step_key: step.status for step in store.list_steps(run_id)}
        return store.get(run_id).status, steps


def _count_the_jobs_of_the_earlier_passes(
    storage: Mapping[str, object], run_id: str
) -> dict[int, int]:
    with _opened_storage(storage) as persistence:
        store = persistence.run_store
        return {
            number: len(store.list_jobs(_find_the_network_run(store, run_id, number)))
            for number in _EARLIER_PASSES
        }


def _find_the_network_run(store: DurableRunStore, run_id: str, pass_number: int) -> str:
    key = f"workflow:{run_id}:{_build_solve_key(pass_number)}"
    found = store.find_run_by_idempotency_key(key)
    assert found is not None, key
    return found.run_id


def _count_runs(client: httpx2.Client) -> int:
    answered = client.get("/runs", params={"limit": 200})
    assert answered.status_code == 200, answered.text
    return int(answered.json()["total"])


def test_a_restart_during_pass_3_continues_at_pass_3_and_repeats_no_earlier_pass(
    storage: Mapping[str, object],
) -> None:
    # Arrange
    with start_server(storage, _SHORT_TAKEOVER) as first, _build_client(first) as client:
        _create_the_proving_network(client)
        _store_the_workflow(client)
        # Before the run, so the count cannot already hold the version that this run saves.
        versions_before = _count_versions(client)
        run_id = _start_the_run(client)
        wait_until(
            lambda: _build_solve_key(_PASS_THAT_IS_STOPPED) in _read_steps(client, run_id),
            f"pass {_PASS_THAT_IS_STOPPED} to start solving",
        )
        before = _read_steps(client, run_id)
        # Without this the solve can end, and the whole run with it, before the stop below.
        # Every assertion then passes on a run that no restart ever touched.
        assert before[_build_solve_key(_PASS_THAT_IS_STOPPED)]["status"] == "running", before
        assert _read_status(client, run_id) == "running"

    # The first server is gone, so this state cannot change. A run that ended in it, or a
    # pass that ended, would make every assertion below pass with no restart behind them.
    status, step_statuses = _read_the_stopped_run(storage, run_id)
    assert not status.is_terminal, status
    stopped_key = _build_solve_key(_PASS_THAT_IS_STOPPED)
    assert step_statuses[stopped_key] is StepStatus.RUNNING, step_statuses

    # Act: the server stopped cleanly above, and a second one starts on the same storage.
    with start_server(storage, _SHORT_TAKEOVER) as second, _build_client(second) as client:
        wait_until(
            lambda: _read_status(client, run_id) not in ("queued", "running"),
            "the run to end after the restart",
        )

        # Assert
        assert _read_status(client, run_id) == "succeeded"
        after = _read_steps(client, run_id)
        # Whole entries: the earlier passes ran before the stop and are untouched by
        # the restart, down to when each started and how it ended.
        for number in _EARLIER_PASSES:
            key = _build_solve_key(number)
            assert after[key] == before[key], key
        solves = [key for key in after if key.endswith("/solve")]
        # One network run for each solve step: a replayed solve sends the idempotency
        # key `workflow:<run id>:<step key>`, so it gets the first run again.
        assert _count_runs(client) == len(solves)
        assert _count_versions(client) == versions_before + 1

    # A replayed solve keeps its network run and adds a job to it, so the count of runs above
    # cannot show that no earlier pass solved again; one job for each of them shows it.
    jobs = _count_the_jobs_of_the_earlier_passes(storage, run_id)
    assert jobs == dict.fromkeys(_EARLIER_PASSES, 1), jobs
