from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from dbos import DBOS, WorkflowStatusString
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import (
    RunInput,
    RunTarget,
)
from tz_ps_runner import HandoverSpace, Runner

from tests.steps.api_client import build_client, get, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _object_store, _start
from tests.support.solve_process_stand_in import (
    ATTEMPTS,
    HEARTBEATS,
    build_stand_in_settings_builder,
)
from tests.support.waits import stops_growing, wait_until
from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_config, get_warehouse


@dataclass
class CancelContext:
    second_run_id: str = ""


@pytest.fixture
def cancel_context() -> CancelContext:
    return CancelContext()


def _start_with_stand_in(
    context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    durable: Mapping[str, object],
) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"durable": dict(durable)}))
    clear_dependencies()
    build_stand_in_settings = build_stand_in_settings_builder(mode)
    monkeypatch.setattr(dependencies, "build_solve_process_settings", build_stand_in_settings)
    _start(context, build_client(context.stack))


class _ExecutorThatStopsPartWayThroughThePublish:
    def __init__(self, runs: DurableRunStore) -> None:
        self.runs = runs

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        self.runs.mark_running(job_id)
        self.runs.mark_publishing(job_id)


def _build_runner_that_stops_part_way_through_the_publish(run_store: DurableRunStore) -> Runner:
    return Runner(
        run_store=run_store,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        executor=_ExecutorThatStopsPartWayThroughThePublish(run_store),
        handover=HandoverSpace(
            _object_store(), build_solved_network_writer(get_config(StorageConfig))
        ),
    )


def _root() -> Path:
    return get_config(StorageConfig).resolved_root_path


def _heartbeat(run_id: str) -> Path:
    return _root() / HEARTBEATS / run_id


def _read_attempts(run_id: str) -> int:
    path = _root() / ATTEMPTS / run_id
    return len(path.read_text().splitlines()) if path.exists() else 0


def _workflow_id(run_id: str) -> str:
    workflow_id = dependencies.get_runner().get_latest_job(run_id).workflow_id
    assert workflow_id is not None
    return workflow_id


def _get_run(context: LifecycleContext, run_id: str) -> Any:
    response = get(_client(context), f"/api/runs/{run_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _cancel(context: LifecycleContext, run_id: str) -> None:
    context.response = post(_client(context), f"/api/runs/{run_id}/cancel")


def _assert_cancelled(run: Any) -> None:
    assert (run["status"], run["failure_reason"], run["error"]) == ("cancelled", None, None), run


@given("a running API whose solves run until they are stopped")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_with_stand_in(lifecycle_context, monkeypatch, "endless", {})


@given("a running API that solves one run at a time, whose solves run until they are stopped")
def _(lifecycle_context: LifecycleContext, monkeypatch: pytest.MonkeyPatch) -> None:
    _start_with_stand_in(lifecycle_context, monkeypatch, "endless", {"worker_concurrency": 1})


@given(
    parsers.parse(
        "a running API whose solves fail with a transient error, and wait {seconds:d} seconds "
        "before a retry"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    request: pytest.FixtureRequest,
    seconds: int,
) -> None:
    durable = {"max_attempts": 3, "backoff_seconds": seconds, "backoff_rate": 1.0}
    _start_with_stand_in(lifecycle_context, monkeypatch, "transient", durable)
    # After the start, because configure_logging replaces the handlers of "dbos", whose
    # records do not reach the root logger where caplog listens.
    logger = logging.getLogger("dbos")
    logger.addHandler(caplog.handler)
    request.addfinalizer(lambda: logger.removeHandler(caplog.handler))


@given("a running API whose runs stop part way through writing their results")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    runner = _build_runner_that_stops_part_way_through_the_publish(run_store)
    overrides = {get_runner_dependency: lambda: runner}
    _start(lifecycle_context, build_client(lifecycle_context.stack, overrides))


@when("the run's solve process has started")
def _(lifecycle_context: LifecycleContext) -> None:
    wait_until(_heartbeat(lifecycle_context.run_id).exists)


def _is_waiting_to_retry(run_id: str) -> bool:
    """DBOS writes a sleep's row before it sleeps. The attempts file is no such signal:
    the stand-in writes its line before the attempt fails, and a cancel landing in
    between lets the workflow end SUCCESS before ``DBOS.cancel_workflow`` reaches it."""
    workflow_id = dependencies.get_runner().get_latest_job(run_id).workflow_id
    if workflow_id is None:
        return False
    steps = DBOS.list_workflow_steps(workflow_id, load_output=False)
    return any(step["function_name"] == "DBOS.sleep" for step in steps)


@when("the run's first attempt has failed")
def _(lifecycle_context: LifecycleContext) -> None:
    wait_until(lambda: _is_waiting_to_retry(lifecycle_context.run_id))
    assert _read_attempts(lifecycle_context.run_id) == 1


@when(parsers.parse('a second run is submitted for "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext, cancel_context: CancelContext, project: str, network: str
) -> None:
    response = post(_client(lifecycle_context), f"{network_url(project, network)}/runs")
    assert response.status_code == 202, response.text
    cancel_context.second_run_id = response.json()["id"]


@when(parsers.parse('a run is submitted for "{project}"/"{network}" with idempotency key "{key}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, key: str) -> None:
    response = _client(lifecycle_context).post(
        f"{network_url(project, network)}/runs", headers={"Idempotency-Key": key}
    )
    lifecycle_context.response = response
    if not lifecycle_context.run_id:
        lifecycle_context.run_id = response.json()["id"]


@when("the run is cancelled")
@when("the first run is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _cancel(lifecycle_context, lifecycle_context.run_id)


@when("the second run is cancelled")
def _(lifecycle_context: LifecycleContext, cancel_context: CancelContext) -> None:
    _cancel(lifecycle_context, cancel_context.second_run_id)


@when(parsers.parse('run "{run_id}" is cancelled'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    _cancel(lifecycle_context, run_id)


@when("the API restarts")
def _(lifecycle_context: LifecycleContext) -> None:
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@then("the answer reads as cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _assert_cancelled(_body(lifecycle_context))


@then("the run reads as cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _assert_cancelled(_get_run(lifecycle_context, lifecycle_context.run_id))


@then("the run reads as running")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _get_run(lifecycle_context, lifecycle_context.run_id)
    assert run["status"] == "running", run


@then("the run's solve process stops")
def _(lifecycle_context: LifecycleContext) -> None:
    wait_until(lambda: stops_growing(_heartbeat(lifecycle_context.run_id)))


def _assert_the_workflow_is_cancelled(run_id: str) -> None:
    status = DBOS.get_workflow_status(_workflow_id(run_id))
    assert status is not None
    assert status.status == WorkflowStatusString.CANCELLED.value, status.status


@then("the run's workflow is cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    _assert_the_workflow_is_cancelled(lifecycle_context.run_id)


@then("the second run's workflow is cancelled")
def _(cancel_context: CancelContext) -> None:
    _assert_the_workflow_is_cancelled(cancel_context.second_run_id)


@then("the second run reads as cancelled, and never started")
def _(lifecycle_context: LifecycleContext, cancel_context: CancelContext) -> None:
    run = _get_run(lifecycle_context, cancel_context.second_run_id)
    _assert_cancelled(run)
    assert run["started_at"] is None, run


@then("no solve process starts for the second run")
def _(lifecycle_context: LifecycleContext, cancel_context: CancelContext) -> None:
    wait_until(lambda: stops_growing(_heartbeat(lifecycle_context.run_id)))
    # A workflow out of every queue that has run no step never starts unless resumed.
    workflow_id = _workflow_id(cancel_context.second_run_id)
    queued = DBOS.list_queued_workflows(
        workflow_ids=[workflow_id], load_input=False, load_output=False
    )
    assert not queued, queued
    steps = DBOS.list_workflow_steps(workflow_id, load_output=False)
    assert not steps, steps
    assert not _heartbeat(cancel_context.second_run_id).exists()


def _has_woken_cancelled(caplog: pytest.LogCaptureFixture, workflow_id: str) -> bool:
    # DBOS logs this once the workflow wakes from its retry wait and reaches the next
    # attempt, which it refuses because the workflow is cancelled.
    line = f"Workflow {workflow_id} was cancelled during execution"
    return any(line in record.getMessage() for record in caplog.records)


@then(parsers.parse("the run made {count:d} attempt, after the retry wait has passed"))
def _(lifecycle_context: LifecycleContext, caplog: pytest.LogCaptureFixture, count: int) -> None:
    run_id = lifecycle_context.run_id
    workflow_id = _workflow_id(run_id)
    wait_until(
        lambda: _read_attempts(run_id) != count or _has_woken_cancelled(caplog, workflow_id),
        "the workflow to wake cancelled or attempt again",
    )
    assert _read_attempts(run_id) == count


@then("the answer names the cancelled run, and reads as cancelled")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["id"] == lifecycle_context.run_id, body
    _assert_cancelled(body)


@then(parsers.parse("the API holds {count:d} run"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    page = get(_client(lifecycle_context), "/api/runs").json()
    assert page["total"] == count, page
