from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from tz_ps_models import StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_workflow import (
    Branch,
    BranchBody,
    BranchResults,
    BranchStart,
    BranchValue,
    Equal,
    Output,
    ReportNotFoundError,
    StepKeyInBranchError,
    Var,
    Workflow,
    WorkflowRun,
    get_workflow_run,
)
from tz_ps_workflow.steps import build_report

_BRANCH_STEPS = '''\
import threading
import time

from tz_ps_workflow import Recovery, get_workflow_run, step
from tz_ps_workflow._engine import get_current_step

# Every branch waits here, so a run that ends proves that they overlapped.
started = threading.Barrier(4, timeout=30.0)

# Every branch holds here until the test releases it, so the live count is the number of
# branches that the engine let start.
_RELEASE_THE_TALLY = threading.Event()

# The first branch sets _AT_THE_FIRST_BRANCH and holds until the test sets _READ_THE_ROWS.
_AT_THE_FIRST_BRANCH = threading.Event()
_READ_THE_ROWS = threading.Event()


def wait_for_the_first_branch() -> None:
    _AT_THE_FIRST_BRANCH.wait(timeout=30.0)


def release_the_first_branch() -> None:
    _READ_THE_ROWS.set()

_LIVE_LOCK = threading.Lock()
# How many branches hold tally_at_once now, and the highest that ever did.
_LIVE = [0, 0]


class PriceTooHighError(Exception):
    pass


def read_highest_at_once() -> int:
    return _LIVE[1]


def wait_for_this_many_at_once(count: int) -> bool:
    """True once exactly ``count`` branches hold the tally, False as soon as more than
    ``count`` do. A limit that does not hold therefore answers False at once, rather than
    leaving the caller to wait for a branch that never comes."""
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        with _LIVE_LOCK:
            if _LIVE[0] > count:
                return False
            if _LIVE[0] == count:
                return True
        time.sleep(0.01)
    return False


def hold_the_tally() -> None:
    _RELEASE_THE_TALLY.clear()


def release_the_tally() -> None:
    _RELEASE_THE_TALLY.set()


def restart_the_tally() -> None:
    # Released by default, so only a test that reads the live count holds the branches.
    _RELEASE_THE_TALLY.set()
    _AT_THE_FIRST_BRANCH.clear()
    _READ_THE_ROWS.clear()
    with _LIVE_LOCK:
        _LIVE[0] = 0
        _LIVE[1] = 0


@step(name="branches.start", version=1, recovery=Recovery.RECOMPUTE)
def start_at(value: float) -> float:
    return value


@step(name="branches.wait_for_each_other", version=1, recovery=Recovery.RECOMPUTE)
def wait_for_each_other(value: float, price: float) -> float:
    started.wait()
    return value + price


@step(name="branches.tally_at_once", version=1, recovery=Recovery.RECOMPUTE)
def tally_at_once(value: float, price: float) -> float:
    """Holds every branch until the test releases it, so the live count is the number of
    branches that the engine let start at once."""
    with _LIVE_LOCK:
        _LIVE[0] += 1
        _LIVE[1] = max(_LIVE[1], _LIVE[0])
    _RELEASE_THE_TALLY.wait(timeout=30.0)
    with _LIVE_LOCK:
        _LIVE[0] -= 1
    return value + price


@step(name="branches.hold_for_the_reader", version=1)
def hold_for_the_reader(value: float, price: float) -> float:
    """Holds the branch that runs it until the test has read the row of every branch. It is a
    RECORD step, so its start writes the batch of statuses that the test reads."""
    _AT_THE_FIRST_BRANCH.set()
    _READ_THE_ROWS.wait(timeout=30.0)
    return value + price


@step(name="branches.refuse_a_high_price", version=1, recovery=Recovery.RECOMPUTE)
def refuse_a_high_price(value: float, price: float) -> float:
    if price >= 160.0:
        raise PriceTooHighError(f"the price {price} is above the cap")
    return value + price


@step(name="branches.refuse_every_price", version=1, recovery=Recovery.RECOMPUTE)
def refuse_every_price(value: float, price: float) -> float:
    raise PriceTooHighError(f"the price {price} is refused")


_CANCELS = [0]


def read_cancel_count() -> int:
    return _CANCELS[0]


@step(name="branches.cancel_the_run", version=1, recovery=Recovery.RECOMPUTE)
def cancel_the_run(value: float, price: float) -> float:
    """Cancels the run from inside the branch that runs first, so every branch after it stops
    before its step."""
    with _LIVE_LOCK:
        _CANCELS[0] += 1
    get_workflow_run(get_current_step().workflow_run_id).cancel()
    return value + price


@step(name="branches.add_prices", version=1)
def add_prices(results: object) -> float:
    return float(sum(outcome.output or 0.0 for outcome in results.outcomes))


@step(name="branches.read_price", version=1, recovery=Recovery.RECOMPUTE)
def read_price(value: float, price: float) -> dict[str, float]:
    if price >= 160.0:
        raise PriceTooHighError(f"the price {price} is above the cap")
    return {"total": value + price, "price_eur": price}


@step(name="branches.sum_a_column", version=1)
def sum_a_column(report: object, column: str) -> float:
    """Calls get_values, so a row with no value fails this step."""
    return float(sum(report.get_values(column)))
'''

_PRICES = (80.0, 120.0, 160.0, 200.0)


@pytest.fixture
def branch_steps(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "branch-steps", {"branch_steps.steps": _BRANCH_STEPS}, {"branches": "branch_steps.steps"}
    )
    module = importlib.import_module("branch_steps.steps")
    module.restart_the_tally()
    return module


def _build_sweep(
    branch_steps: types.ModuleType,
    step_name: str,
    *,
    max_parallel: int = 4,
    prices: tuple[float, ...] = _PRICES,
    after: str | None = None,
) -> Workflow:
    body = BranchBody().add_step(
        "price-step", getattr(branch_steps, step_name), BranchStart(), price=BranchValue("price")
    )
    workflow = (
        Workflow("sweep")
        .add_variable("base", float, default=0.0)
        .add_step("load", branch_steps.start_at, Var("base"))
        .add_branches("sweep", over={"price": prices}, max_parallel=max_parallel, body=body)
    )
    if after is not None:
        workflow.add_step("total", getattr(branch_steps, after), Output("sweep"))
    return workflow


def _run(workflow: Workflow) -> WorkflowRun:
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=1.0))


def _list_branch_rows(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    rows = list_step_keys_and_statuses(run)
    return [(key, status) for key, status in rows if key.count("/") == 1]


def test_the_branches_of_one_run_run_at_the_same_time(branch_steps: types.ModuleType) -> None:
    """Every branch waits on a barrier of four, so a run that ends proves they overlapped."""
    # Act
    run = _run(_build_sweep(branch_steps, "wait_for_each_other"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _list_branch_rows(run) == [
        ("sweep/1", StepStatus.SUCCEEDED),
        ("sweep/2", StepStatus.SUCCEEDED),
        ("sweep/3", StepStatus.SUCCEEDED),
        ("sweep/4", StepStatus.SUCCEEDED),
    ]


def test_no_more_branches_run_at_once_than_the_parallel_limit(
    branch_steps: types.ModuleType,
) -> None:
    """Every branch holds until the test releases it, so the live count is the number the
    engine let start. The test waits for the limit to be reached and answers False as soon
    as a third branch arrives, so it never waits for a branch that should not come."""
    # Arrange
    branch_steps.hold_the_tally()
    started = _build_sweep(branch_steps, "tally_at_once", max_parallel=2).run(
        project=RUN_PROJECT, base=1.0
    )

    # Act
    reached_the_limit = branch_steps.wait_for_this_many_at_once(2)

    # Assert
    branch_steps.release_the_tally()
    run = get_finished_run(started)
    assert reached_the_limit
    assert branch_steps.read_highest_at_once() == 2
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED


def test_each_step_of_a_branch_takes_the_branch_number_in_its_key(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "tally_at_once"))

    # Assert
    keys = [key for key, _ in list_step_keys_and_statuses(run)]
    assert sorted(key for key in keys if key.endswith("price-step")) == [
        "sweep/1/price-step",
        "sweep/2/price-step",
        "sweep/3/price-step",
        "sweep/4/price-step",
    ]


def test_a_failed_branch_leaves_the_others_to_finish_and_the_run_partially_succeeds(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.PARTIALLY_SUCCEEDED
    assert _list_branch_rows(run) == [
        ("sweep/1", StepStatus.SUCCEEDED),
        ("sweep/2", StepStatus.SUCCEEDED),
        ("sweep/3", StepStatus.FAILED),
        ("sweep/4", StepStatus.FAILED),
    ]


def test_a_failed_branch_keeps_the_error_of_its_step_as_its_reason(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    failed = next(row for row in run.list_step_statuses() if row.step_key == "sweep/3")
    assert (failed.error_type, failed.error_message) == (
        "PriceTooHighError",
        "the price 160.0 is above the cap",
    )


def test_the_branches_step_is_partially_succeeded_when_one_branch_fails(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    row = next(held for held in run.list_step_statuses() if held.step_key == "sweep")
    assert row.status is StepStatus.PARTIALLY_SUCCEEDED


def test_a_run_whose_branches_all_fail_ends_failed_after_the_steps_after_them(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_every_price", after="add_prices"))

    # Assert
    rows = dict(list_step_keys_and_statuses(run))
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert rows["sweep"] is StepStatus.FAILED
    assert rows["total"] is StepStatus.SUCCEEDED


def test_a_step_after_the_branches_reads_the_output_of_each_branch(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "tally_at_once", after="add_prices"))

    # Assert
    assert run.get_step_output("total") == sum(1.0 + price for price in _PRICES)


def test_the_branches_step_keeps_one_outcome_for_each_branch_with_its_values(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    results = run.get_step_output("sweep")
    assert isinstance(results, BranchResults)
    assert [outcome.branch_key for outcome in results.outcomes] == [
        "sweep/1",
        "sweep/2",
        "sweep/3",
        "sweep/4",
    ]
    assert [outcome.values for outcome in results.outcomes] == [
        {"price": price} for price in _PRICES
    ]
    assert [outcome.output for outcome in results.outcomes] == [81.0, 121.0, None, None]


def test_every_branch_holds_a_not_started_row_before_its_first_step(
    branch_steps: types.ModuleType,
) -> None:
    """The row is written and flushed before the first branch starts, so a reader of a
    running run sees the whole list. One branch at a time holds the other three at their
    rows, so the read has a point to stand on."""
    # Arrange
    started = _build_sweep(branch_steps, "hold_for_the_reader", max_parallel=1).run(
        project=RUN_PROJECT, base=1.0
    )
    branch_steps.wait_for_the_first_branch()

    # Act
    rows = _list_branch_rows_by_key(started.run_id)

    # Assert
    branch_steps.release_the_first_branch()
    get_finished_run(started)
    assert rows == {
        "sweep/1": StepStatus.RUNNING,
        "sweep/2": StepStatus.NOT_STARTED,
        "sweep/3": StepStatus.NOT_STARTED,
        "sweep/4": StepStatus.NOT_STARTED,
    }


def _list_branch_rows_by_key(run_id: str) -> dict[str, StepStatus]:
    return {
        row.step_key: row.status
        for row in get_workflow_run(run_id).list_step_statuses()
        if row.step_key.count("/") == 1
    }


def test_a_cancel_inside_a_branch_starts_no_later_branch_and_ends_the_run_cancelled(
    branch_steps: types.ModuleType,
) -> None:
    """With a limit of one, one branch runs at a time. The first to run cancels the run, so
    every branch after it stops before its step, whichever branch ran first."""
    # Act
    run = _run(_build_sweep(branch_steps, "cancel_the_run", max_parallel=1))

    # Assert
    statuses = [status for _, status in _list_branch_rows(run)]
    assert run.get_status().status is WorkflowRunStatus.CANCELLED
    assert statuses.count(StepStatus.SUCCEEDED) == 1
    assert statuses.count(StepStatus.CANCELLED) == 3
    assert branch_steps.read_cancel_count() == 1


def test_a_run_from_the_step_after_the_branches_reuses_every_branch_and_runs_none(
    branch_steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_sweep(branch_steps, "tally_at_once", after="add_prices")
    earlier = _run(workflow)
    branch_steps.restart_the_tally()

    # Act
    again = get_finished_run(workflow.run_from(earlier, "total"))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert branch_steps.read_highest_at_once() == 0
    assert _list_branch_rows(again) == [
        ("sweep/1", StepStatus.REUSED),
        ("sweep/2", StepStatus.REUSED),
        ("sweep/3", StepStatus.REUSED),
        ("sweep/4", StepStatus.REUSED),
    ]


def test_a_run_from_after_branches_that_did_not_all_succeed_reuses_them_and_succeeds(
    branch_steps: types.ModuleType,
) -> None:
    """The second run ran no branch, so none of it could fail. The reused outcomes still hold
    what each branch did, so a collect step after it makes the same report."""
    # Arrange
    workflow = _build_sweep(branch_steps, "refuse_a_high_price", after="add_prices")
    earlier = _run(workflow)
    assert earlier.get_status().status is WorkflowRunStatus.PARTIALLY_SUCCEEDED

    # Act
    again = get_finished_run(workflow.run_from(earlier, "total"))

    # Assert
    assert again.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert [row[1] for row in _list_branch_rows(again)] == [StepStatus.REUSED] * len(_PRICES)
    results = again.get_step_output("sweep")
    assert isinstance(results, BranchResults)
    assert [outcome.output for outcome in results.outcomes] == [81.0, 121.0, None, None]


def test_a_run_from_the_step_after_the_branches_reads_the_earlier_outcomes(
    branch_steps: types.ModuleType,
) -> None:
    # Arrange
    workflow = _build_sweep(branch_steps, "tally_at_once", after="add_prices")
    earlier = _run(workflow)

    # Act
    again = get_finished_run(workflow.run_from(earlier, "total"))

    # Assert
    assert again.get_step_output("total") == sum(1.0 + price for price in _PRICES)
    reused = next(row for row in again.list_step_statuses() if row.step_key == "sweep")
    assert (reused.status, reused.reused_from_run_id) == (StepStatus.REUSED, earlier.run_id)


@pytest.mark.parametrize("step_key", ["sweep/3", "sweep/3/price-step"])
def test_a_run_from_a_step_inside_a_branch_is_refused_before_anything_runs(
    branch_steps: types.ModuleType, step_key: str
) -> None:
    # Arrange
    workflow = _build_sweep(branch_steps, "tally_at_once")
    earlier = _run(workflow)
    branch_steps.restart_the_tally()

    # Act / Assert
    with pytest.raises(StepKeyInBranchError, match="never inside one of its branches"):
        workflow.run_from(earlier, step_key)
    assert branch_steps.read_highest_at_once() == 0


def test_a_run_up_to_a_step_inside_a_branch_is_refused(branch_steps: types.ModuleType) -> None:
    workflow = _build_sweep(branch_steps, "tally_at_once")

    with pytest.raises(StepKeyInBranchError, match="never inside one of its branches"):
        workflow.run(project=RUN_PROJECT, base=1.0, up_to="sweep/2")


def _build_collecting_sweep(
    branch_steps: types.ModuleType, step_name: str = "read_price", after: str | None = None
) -> Workflow:
    body = BranchBody().add_step(
        "price-step", getattr(branch_steps, step_name), BranchStart(), price=BranchValue("price")
    )
    workflow = (
        Workflow("sweep")
        .add_variable("base", float, default=0.0)
        .add_step("load", branch_steps.start_at, Var("base"))
        .add_branches("sweep", over={"price": _PRICES}, max_parallel=4, body=body)
        .add_step("table", build_report, Output("sweep"))
    )
    if after is not None:
        workflow.add_step(
            "total", getattr(branch_steps, after), Output("table"), column="price_eur"
        )
    return workflow


def test_a_report_holds_one_row_for_each_branch_and_reads_back_from_the_store(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_collecting_sweep(branch_steps))

    # Assert
    report = run.get_report("table")
    assert run.get_status().status is WorkflowRunStatus.PARTIALLY_SUCCEEDED
    assert report.columns == ("total", "price_eur")
    assert [row.row_key for row in report.rows] == ["sweep/1", "sweep/2", "sweep/3", "sweep/4"]
    assert report.list_values("price_eur") == [80.0, 120.0, None, None]
    assert [row.reason for row in report.rows][2] == "the price 160.0 is above the cap"


def test_a_report_reads_back_through_a_handle_that_this_process_did_not_start(
    branch_steps: types.ModuleType,
) -> None:
    # Arrange
    run = _run(_build_collecting_sweep(branch_steps))

    # Act
    reports = get_workflow_run(run.run_id).list_reports()

    # Assert
    assert [report.step_key for report in reports] == ["table"]


def test_a_run_with_no_report_for_a_step_refuses_to_read_one(
    branch_steps: types.ModuleType,
) -> None:
    run = _run(_build_collecting_sweep(branch_steps))

    with pytest.raises(ReportNotFoundError, match="'no-such-step'"):
        run.get_report("no-such-step")


def test_a_step_that_needs_every_value_fails_on_a_row_with_none(
    branch_steps: types.ModuleType,
) -> None:
    # Act
    run = _run(_build_collecting_sweep(branch_steps, after="sum_a_column"))

    # Assert
    failed = next(row for row in run.list_step_statuses() if row.step_key == "total")
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert (failed.status, failed.error_type) == (StepStatus.FAILED, "MissingReportValueError")
    assert failed.error_message is not None and "'sweep/3', 'sweep/4'" in failed.error_message


def test_each_branch_has_a_node_state_for_each_step_of_its_body(
    branch_steps: types.ModuleType,
) -> None:
    """The run page draws the body once for each branch, so every branch has its own node."""
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    body = [state for state in run.list_node_statuses() if state.step_id == "price-step"]
    assert [state.step_key for state in body] == [
        "sweep/1/price-step",
        "sweep/2/price-step",
        "sweep/3/price-step",
        "sweep/4/price-step",
    ]
    assert [state.passes for state in body] == [(1,), (2,), (3,), (4,)]


def test_a_condition_at_the_end_of_a_branch_that_succeeded_answers_succeeded(
    branch_steps: types.ModuleType,
) -> None:
    """The branch ran its whole body, so its trailing condition was reached even though the
    path it took wrote no record. Without that, the run page shows the condition as not
    started under a branch that plainly finished."""
    # Arrange: the branches of 80 and 120 succeed and take the empty path, which writes no
    # record; 160 and 200 fail before the condition, so the run ends partially succeeded.
    body = (
        BranchBody()
        .add_step(
            "price-step",
            branch_steps.refuse_a_high_price,
            BranchStart(),
            price=BranchValue("price"),
        )
        .add_condition(
            "is-dear",
            Equal(BranchValue("price"), 999.0),
            then=Branch().add_step("note", branch_steps.tally_at_once, price=BranchValue("price")),
            otherwise=Branch(),
        )
    )
    workflow = (
        Workflow("sweep")
        .add_variable("base", float, default=0.0)
        .add_step("load", branch_steps.start_at, Var("base"))
        .add_branches("sweep", over={"price": _PRICES}, max_parallel=4, body=body)
    )

    # Act
    run = _run(workflow)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.PARTIALLY_SUCCEEDED
    by_key = {state.step_key: state for state in run.list_node_statuses()}
    assert by_key["sweep/1/is-dear"].status.value == "succeeded"
    assert by_key["sweep/2/is-dear"].status.value == "succeeded"


def test_each_branch_has_a_pass_state_with_its_values_and_its_status(
    branch_steps: types.ModuleType,
) -> None:
    """The strip of branches on the run page reads one dot for each pass state."""
    # Act
    run = _run(_build_sweep(branch_steps, "refuse_a_high_price"))

    # Assert
    states = [state for state in run.list_pass_statuses() if state.loop_key == "sweep"]
    assert [state.passes for state in states] == [(1,), (2,), (3,), (4,)]
    assert [state.status.value for state in states] == [
        "succeeded",
        "succeeded",
        "failed",
        "failed",
    ]
    assert [state.item for state in states] == [{"price": price} for price in _PRICES]
    assert states[2].detail == "the price 160.0 is above the cap"


def test_a_branches_step_that_has_not_started_still_gives_a_node_for_each_branch(
    branch_steps: types.ModuleType,
) -> None:
    """A branches step reads its branches from its own values, so the page draws them all
    before the run reaches it."""
    # Arrange
    workflow = _build_sweep(branch_steps, "tally_at_once")
    started = workflow.run(project=RUN_PROJECT, base=1.0)

    # Act
    states = get_workflow_run(started.run_id).list_node_statuses()

    # Assert
    get_finished_run(started)
    body = [state for state in states if state.step_id == "price-step"]
    assert len(body) == 4
