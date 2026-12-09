from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig, WorkflowRunStore, build_workflow_run_store
from tz_ps_models import StepRecord, StepStatus, WorkflowRunRequest
from tz_ps_workflow._run_report import RunReport

_RUN = "run-of-a-replay"
_BRANCH = "sweep/1"
_REASON = "the solve is infeasible"


@pytest.fixture
def workflow_run_store(tmp_path: Path) -> WorkflowRunStore:
    store = build_workflow_run_store(StorageConfig(root_path=str(tmp_path)))
    store.create(_RUN, WorkflowRunRequest(code_hash="abc", values={}), executor_id="executor-1")
    return store


def _record_an_infeasible_branch(store: WorkflowRunStore) -> None:
    store.record_steps(
        _RUN,
        [
            StepRecord(
                step_key=_BRANCH,
                status=StepStatus.INFEASIBLE,
                started_at=datetime(2026, 11, 14, tzinfo=UTC),
                finished_at=datetime(2026, 11, 14, 0, 0, 1, tzinfo=UTC),
                detail=_REASON,
            )
        ],
    )


def test_a_replayed_branch_keeps_the_status_that_the_attempt_which_ran_it_wrote(
    workflow_run_store: WorkflowRunStore,
) -> None:
    """A replay runs no step of the branch, so the report holds none of its children and
    cannot work the end out again. Without the prior row it would read succeeded."""
    # Arrange
    _record_an_infeasible_branch(workflow_run_store)
    report = RunReport(_RUN, "executor-1", workflow_run_store)
    report.load_prior_rows([_BRANCH])
    report.record_pass_started(_BRANCH, {"price": 80.0})

    # Act
    report.record_pass_replayed(_BRANCH)

    # Assert
    ended = report.get_step(_BRANCH)
    assert (ended.status, ended.detail) == (StepStatus.INFEASIBLE, _REASON)


def test_a_replayed_branch_that_the_store_never_held_reads_succeeded(
    workflow_run_store: WorkflowRunStore,
) -> None:
    # Arrange
    report = RunReport(_RUN, "executor-1", workflow_run_store)
    report.load_prior_rows([_BRANCH])
    report.record_pass_started(_BRANCH, {"price": 80.0})

    # Act
    report.record_pass_replayed(_BRANCH)

    # Assert
    assert report.get_step(_BRANCH).status is StepStatus.SUCCEEDED


def test_a_branch_that_ran_in_this_attempt_reads_the_end_of_its_own_steps(
    workflow_run_store: WorkflowRunStore,
) -> None:
    """The prior row of an earlier attempt must not reach a branch that ran again."""
    # Arrange
    _record_an_infeasible_branch(workflow_run_store)
    report = RunReport(_RUN, "executor-1", workflow_run_store)
    report.load_prior_rows([_BRANCH])
    report.record_pass_started(_BRANCH, {"price": 80.0})
    report.record_step_started(f"{_BRANCH}/solve")
    report.record_step_succeeded(f"{_BRANCH}/solve")

    # Act
    report.record_pass_ended(_BRANCH, StepStatus.SUCCEEDED)

    # Assert
    assert report.get_step(_BRANCH).status is StepStatus.SUCCEEDED
