"""The composition root reaches the workflow engine of ``tz_ps_workflow``, a package above it,
through the ``tz_ps_conductor.workflow_runs`` entry point group (decision 33 of the design)."""

from __future__ import annotations

import importlib.metadata
from pathlib import Path

import pytest
from dbos import DBOS, WorkflowHandle
from tz_ps_datawarehouse import StorageConfig, WorkflowRunNotFoundError, build_workflow_run_store
from tz_ps_durable_runner import DbosWorkflowRunExecutor
from tz_ps_durable_runner.errors import WorkflowRunsNotBoundError
from tz_ps_durable_runner.runtime import build_run_workflow_id, submit_taken_over_run
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus
from tz_ps_ports import InProcessStepRecorder
from tz_ps_testing.workflow_runs import NO_DELETIONS
from tz_ps_workflow._durable_runs import WorkflowEngine

from tz_ps_conductor import dependencies
from tz_ps_conductor.dependencies import (
    WORKFLOW_RUNS_ENTRY_POINT_GROUP,
    build_object_store,
    discover_workflow_runs,
    find_workflow_engine,
    get_runner,
    get_workflow_run_store,
    stop_persistence,
)


def test_tz_ps_workflow_announces_its_engine_and_no_other_package_announces_one() -> None:
    announced = importlib.metadata.entry_points(group=WORKFLOW_RUNS_ENTRY_POINT_GROUP)

    assert [
        (entry_point.dist.name if entry_point.dist else None, entry_point.load())
        for entry_point in announced
    ] == [("tz-ps-workflow", WorkflowEngine)]


def test_the_discovered_engine_runs_a_run_from_the_stores_that_the_root_gives_it(
    tmp_path: Path,
) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path / "given"))
    store = build_workflow_run_store(storage)
    request = WorkflowRunRequest(code_hash="0" * 64, values={})
    store.create("given-run", request, executor_id="this-test")

    # Act
    engine = discover_workflow_runs(store, build_object_store(storage), NO_DELETIONS)
    assert isinstance(engine, WorkflowEngine)
    engine.run("given-run", InProcessStepRecorder())

    # Assert
    state = store.get("given-run").state
    assert state.status is WorkflowRunStatus.FAILED
    assert state.note is not None and "holds no module" in state.note


def test_the_durable_runtime_that_get_runner_starts_runs_a_workflow_run_with_the_engine() -> None:
    # Arrange
    get_runner()

    # Act
    DbosWorkflowRunExecutor().submit_workflow_run("no-such-run")

    # Assert
    handle: WorkflowHandle[None] = DBOS.retrieve_workflow(build_run_workflow_id("no-such-run"))
    with pytest.raises(WorkflowRunNotFoundError):
        handle.get_result()


def test_a_run_that_reaches_a_process_with_no_engine_waits_and_fails_at_its_take_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The run waits while this process lives, and no take-over resumes it: the durable
    workflow of the run has ended, so the hand-off refuses it and the process that takes the
    run over records it failed."""
    # Arrange
    monkeypatch.setattr(dependencies, "discover_workflow_runs", lambda *_: None)
    get_runner()
    store = get_workflow_run_store()
    request = WorkflowRunRequest(code_hash="0" * 64, values={})
    store.create("run-with-no-engine", request, executor_id=DBOS.executor_id)

    # Act
    DbosWorkflowRunExecutor().submit_workflow_run("run-with-no-engine")

    # Assert
    handle: WorkflowHandle[None] = DBOS.retrieve_workflow(
        build_run_workflow_id("run-with-no-engine")
    )
    with pytest.raises(WorkflowRunsNotBoundError):
        handle.get_result()
    assert store.get("run-with-no-engine").status is WorkflowRunStatus.QUEUED
    # False is what makes the take-over record the run failed; tz_ps_workflow's
    # test_a_run_whose_durable_workflow_ended_without_its_end_fails_at_its_take_over covers
    # that step.
    assert submit_taken_over_run("run-with-no-engine") is False


def test_the_root_builds_one_engine_for_the_process() -> None:
    """The runner takes its engine at its start and the capabilities route reads one on each
    request, so a second engine would let the two answer differently."""
    engine = find_workflow_engine()

    assert engine is not None
    assert find_workflow_engine() is engine


def test_the_root_builds_the_engine_again_once_its_persistence_stops() -> None:
    """The engine holds the workflow run store, so one kept past a stop would read through
    a store that has stopped."""
    first = find_workflow_engine()
    stop_persistence()

    assert find_workflow_engine() is not first
