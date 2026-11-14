"""Keeping the runs of a workflow for one month, by plan."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import RunRequest
from tz_ps_models import NetworkRef, NewVersionTarget, StoredVersionInput, VersionId

from tests.steps.api_client import build_client, build_config
from tests.steps.api_lifecycle import LifecycleContext, _body, _start
from tests.steps.workflow_run_reads import WorkflowRunReadsContext
from tz_ps_composer.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_run_retention,
    get_runner,
    get_workflow_run_store,
    get_workflow_runs,
)


@dataclass
class RunHistorySweepContext:
    network_run_id: str | None = None


@pytest.fixture
def run_history_sweep_context() -> RunHistorySweepContext:
    return RunHistorySweepContext()


_NETWORK = NetworkRef(project="Demo", name="one-bus", version_id=VersionId("v1"))


@given(parsers.parse('the server is on the "{plan}" plan'))
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    plan: str,
) -> None:
    config = build_config(default_storage, {"run_history": {"plan": plan}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(parsers.parse('a network run submitted under the idempotency key "{key}"'))
def _(run_history_sweep_context: RunHistorySweepContext, key: str) -> None:
    request = RunRequest(
        input=StoredVersionInput(network=_NETWORK), target=NewVersionTarget(), method="optimize"
    )
    run_history_sweep_context.network_run_id = (
        get_runner().runs.submit(request, idempotency_key=key).run_id
    )


@when("the server sweeps")
def _() -> None:
    _sweep(datetime.now(UTC))


@when(parsers.parse('the server sweeps {days:d} days after workflow run "{label}" finished'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, days: int, label: str) -> None:
    run_id = workflow_run_reads_context.run_ids[label]
    finished = get_workflow_run_store().get(run_id).finished_at
    assert finished is not None, f"workflow run {label!r} has not ended"
    _sweep(finished + timedelta(days=days))


def _sweep(now: datetime) -> None:
    runs = get_workflow_runs()
    assert runs is not None, "no package announces a workflow engine"
    runs.discard_expired_runs(get_run_retention(), now)


@then(parsers.parse("the workflow run listing holds {count:d} runs"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    items = _body(lifecycle_context)["items"]
    assert len(items) == count, items


@then(parsers.parse('workflow run "{label}" is still held'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str) -> None:
    run_id = workflow_run_reads_context.run_ids[label]
    assert get_workflow_run_store().get(run_id).run_id == run_id


@then("the network run is still held")
def _(run_history_sweep_context: RunHistorySweepContext) -> None:
    run_id = run_history_sweep_context.network_run_id
    assert run_id is not None
    assert get_runner().runs.get(run_id).run_id == run_id
