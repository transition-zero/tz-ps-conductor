from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, cast

from tz_ps_models import StepStatus
from tz_ps_ports import StepNotRecordedError

from tz_ps_workflow._branch_results import BranchOutcome, BranchResults
from tz_ps_workflow._branch_runs import BranchRun, build_branches, validate_parallel_limit
from tz_ps_workflow._engine import (
    RunCancelledError,
    build_step_key,
    get_active_branch_runner,
    get_active_output_recorder,
    get_active_report,
    get_active_stop,
    validate_run_not_cancelled,
)
from tz_ps_workflow._progress_logs import log_pass_ended, log_pass_started
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow._run_stops import RunStop, RunStoppedError


def run_branches[T](
    body_function: Callable[..., T],
    /,
    *,
    over: Mapping[str, tuple[object, ...]],
    start: object,
    max_parallel: int,
    id: str,
    **variables: object,
) -> BranchResults[T]:
    """Runs the body once for each set of values in ``over``, up to ``max_parallel`` at a time,
    and gives one outcome for each branch in the order of the values. A branch that fails stops
    only itself. The branches step has a row of its own in the run's statuses, and so does each
    branch, with its values."""
    rows = _build_branch_rows(id)
    rows.record_started()
    with rows.record_end():
        outcomes = rows.run_branches(body_function, over, start, max_parallel, variables)
        results = BranchResults(outcomes=cast("tuple[BranchOutcome[T], ...]", outcomes))
        rows.record_results(results)
        rows.record_end_of_branches(outcomes)
        return results


@dataclass(frozen=True)
class _BranchRows:
    """The row of a branches step, and the row of each of its branches."""

    key: str
    report: RunReport
    stop: RunStop
    run_in_parallel: Callable[[BranchRun], tuple[BranchOutcome[object], ...]]
    record_output: Callable[[str, object], None]

    def record_results(self, results: BranchResults[Any]) -> None:
        """Kept before the branches step's own row ends, as a loop keeps its output."""
        self.record_output(self.key, results)

    def record_started(self) -> None:
        self.report.record_step_started(self.key)

    def run_branches(
        self,
        body_function: Callable[..., object],
        over: Mapping[str, tuple[object, ...]],
        start: object,
        max_parallel: object,
        variables: Mapping[str, object],
    ) -> tuple[BranchOutcome[object], ...]:
        branches = build_branches(self.key, over)
        limit = validate_parallel_limit(self.key, max_parallel)
        self.report.record_rows_not_started(
            [branch.row_key for branch in branches],
            [dict(branch.stored_values) for branch in branches],
        )
        self.report.write_steps()
        for branch in branches:
            log_pass_started(self.report.get_step(branch.row_key))
        run = BranchRun(self.key, body_function, start, variables, branches, limit)
        outcomes = self.run_in_parallel(run)
        for branch in branches:
            log_pass_ended(self.report.get_step(branch.row_key))
        return outcomes

    def record_end_of_branches(self, outcomes: Sequence[BranchOutcome[object]]) -> None:
        """A cancel of a branch cancels the run, as a cancel of a step does."""
        if any(outcome.status is StepStatus.CANCELLED for outcome in outcomes):
            raise RunCancelledError(f"the run was cancelled during the branches step {self.key!r}")
        self.report.record_branches_ended(self.key, _build_branches_status(outcomes))

    @contextmanager
    def record_end(self) -> Iterator[None]:
        """Records the end of the branches step's own row when its block raises."""
        try:
            yield
        except StepNotRecordedError:
            raise
        except RunCancelledError:
            self.report.record_step_ended(self.key, StepStatus.CANCELLED)
            raise
        except RunStoppedError:
            self.report.record_step_ended(self.key, StepStatus.STOPPED)
            raise
        except Exception as error:
            self.report.record_step_failed(self.key, error)
            raise
        self._validate_not_stop()

    def _validate_not_stop(self) -> None:
        if self.stop.is_stop(self.key):
            validate_run_not_cancelled(self.report)
        self.stop.validate_not_stop(self.key)


def _build_branches_status(outcomes: Sequence[BranchOutcome[object]]) -> StepStatus:
    """Decision 7 of #1437: the steps after a branches step run whatever its branches did."""
    succeeded = sum(outcome.is_succeeded for outcome in outcomes)
    if succeeded == len(outcomes):
        return StepStatus.SUCCEEDED
    return StepStatus.PARTIALLY_SUCCEEDED if succeeded else StepStatus.FAILED


def _build_branch_rows(branches_id: str) -> _BranchRows:
    """Raises StepOutsideRunError outside a run."""
    caller = f"the branches step {branches_id!r}"
    rows = _BranchRows(
        build_step_key(branches_id),
        get_active_report(caller),
        get_active_stop(caller),
        get_active_branch_runner(caller),
        get_active_output_recorder(caller),
    )
    validate_run_not_cancelled(rows.report)
    return rows
