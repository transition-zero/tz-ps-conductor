"""The composition root reaches the workflow engine of ``tz_ps_workflow``, a package above it,
through the ``tz_ps_composer.workflow_runs`` entry point group (decision 32 of the design)."""

from __future__ import annotations

import importlib.metadata

import pytest
from dbos import DBOS, WorkflowHandle
from tz_ps_datawarehouse import WorkflowRunNotFoundError
from tz_ps_durable_runner import DbosWorkflowRunExecutor
from tz_ps_durable_runner.runtime import build_run_workflow_id
from tz_ps_workflow._durable_runs import WorkflowEngine

from tz_ps_composer.dependencies import (
    WORKFLOW_RUNS_ENTRY_POINT_GROUP,
    discover_workflow_runs,
    get_runner,
)


def test_tz_ps_workflow_announces_its_engine_and_no_other_package_announces_one() -> None:
    announced = importlib.metadata.entry_points(group=WORKFLOW_RUNS_ENTRY_POINT_GROUP)

    assert [
        (entry_point.dist.name if entry_point.dist else None, entry_point.load())
        for entry_point in announced
    ] == [("tz-ps-workflow", WorkflowEngine)]


def test_the_composition_root_discovers_the_announced_engine() -> None:
    assert isinstance(discover_workflow_runs(), WorkflowEngine)


def test_the_durable_runtime_that_get_runner_starts_runs_a_workflow_run_with_the_engine() -> None:
    # Arrange
    get_runner()

    # Act
    DbosWorkflowRunExecutor().submit_workflow_run("no-such-run")

    # Assert
    handle: WorkflowHandle[None] = DBOS.retrieve_workflow(build_run_workflow_id("no-such-run"))
    with pytest.raises(WorkflowRunNotFoundError):
        handle.get_result()
