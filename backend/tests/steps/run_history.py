"""Keeping the runs of a workflow for one month."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import RunRequest
from tz_ps_datawarehouse.errors import ProjectNotFoundError, WorkflowRunNotFoundError
from tz_ps_models import (
    AuthoringStep,
    NetworkRef,
    NewVersionTarget,
    StoredVersionInput,
    VersionId,
)

from tests.steps.api_client import build_client, build_config
from tests.steps.api_lifecycle import LifecycleContext, _body, _start
from tests.steps.workflow_run_reads import WorkflowRunReadsContext
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    find_workflow_engine,
    get_run_retention,
    get_runner,
    get_workflow_run_store,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


@dataclass
class RunHistorySweepContext:
    network_run_id: str | None = None
    child_run_ids: list[str] = field(default_factory=list)


@pytest.fixture
def run_history_sweep_context() -> RunHistorySweepContext:
    return RunHistorySweepContext()


_NETWORK = NetworkRef(project="Demo", name="one-bus", version_id=VersionId("v1"))

_CHILD = Path(__file__).resolve().parent.parent / "support" / "workflow_run_child.py"

CHILD_SECONDS = 300.0


@given("the server keeps only the latest run of each workflow")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> None:
    _start_keeping(lifecycle_context, monkeypatch, default_storage, "latest")


@given("the server keeps every run of each workflow")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
) -> None:
    _start_keeping(lifecycle_context, monkeypatch, default_storage, "every")


def _start_keeping(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, object],
    kept_runs: str,
) -> None:
    config = build_config(default_storage, {"run_history": {"kept_runs": kept_runs}})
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
    _sweep_after(workflow_run_reads_context, label, timedelta(days=days))


@when(
    parsers.parse(
        'the server sweeps one second past {days:d} days after workflow run "{label}" finished'
    )
)
def _(workflow_run_reads_context: WorkflowRunReadsContext, days: int, label: str) -> None:
    _sweep_after(workflow_run_reads_context, label, timedelta(days=days, seconds=1))


def _sweep_after(
    workflow_run_reads_context: WorkflowRunReadsContext, label: str, age: timedelta
) -> None:
    run_id = workflow_run_reads_context.run_ids[label]
    finished = get_workflow_run_store().get(run_id).finished_at
    assert finished is not None, f"workflow run {label!r} has not ended"
    _sweep(finished + age)


def _sweep(now: datetime) -> None:
    runs = find_workflow_engine()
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


@given(parsers.parse('workflow run "{label}" saved a version of network "{name}"'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, name: str) -> None:
    """A version as the save step writes one, naming the run that wrote it, so a sweep that
    deleted a version or its provenance is caught."""
    run_id = workflow_run_reads_context.run_ids[label]
    project = _get_or_create_demo()
    network = _build_one_bus(name)
    first = project.save_network(network, title="v1")
    project.save_step_version(
        network,
        name,
        parent_version_id=first.version_id,
        title=f"saved by {label}",
        authored_by=AuthoringStep(workflow_run_id=run_id, step_key="store"),
    )


def _get_or_create_demo() -> Project:
    """The scenarios write run records, not real runs, so no step has made the project."""
    try:
        return Project.get("Demo")
    except ProjectNotFoundError:
        return Project.create("Demo")


def _build_one_bus(name: str) -> Network:
    network = Network(name=name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.add_component("Bus", "bus")
    return network


@then(parsers.parse('network "{name}" still holds the version that workflow run "{label}" saved'))
def _(workflow_run_reads_context: WorkflowRunReadsContext, label: str, name: str) -> None:
    run_id = workflow_run_reads_context.run_ids[label]
    versions = Project.get("Demo").list_versions(name)
    steps = [version.authoring_step for version in versions if version.authoring_step is not None]
    assert [(step.workflow_run_id, step.step_key) for step in steps] == [(run_id, "store")], (
        versions
    )


@given(parsers.parse('{count:d} runs of "{workflow}" ran in a second process'))
def _(
    run_history_sweep_context: RunHistorySweepContext,
    tmp_path: Path,
    count: int,
    workflow: str,
) -> None:
    """A real workflow, through the API a notebook uses, so the sweep meets a history that
    no step wrote by hand. The child takes no root lock, as a notebook does not."""
    config_path = tmp_path / "child-config.json"
    config_path.write_text(os.environ[ENV_VAR], encoding="utf-8")
    result_path = tmp_path / "child-result.json"
    completed = subprocess.run(  # noqa: S603
        [sys.executable, str(_CHILD), str(config_path), str(result_path), str(count)],
        capture_output=True,
        text=True,
        timeout=CHILD_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    run_history_sweep_context.child_run_ids = json.loads(result_path.read_text())["run_ids"]
    assert len(run_history_sweep_context.child_run_ids) == count


@then(parsers.parse("the second process's run {position:d} is {state}"))
def _(run_history_sweep_context: RunHistorySweepContext, position: int, state: str) -> None:
    run_id = run_history_sweep_context.child_run_ids[position - 1]
    held = _is_held(run_id)
    assert held == (state == "held"), f"run {position} is {'held' if held else 'gone'}"


def _is_held(run_id: str) -> bool:
    try:
        get_workflow_run_store().get(run_id)
    except WorkflowRunNotFoundError:
        return False
    return True
