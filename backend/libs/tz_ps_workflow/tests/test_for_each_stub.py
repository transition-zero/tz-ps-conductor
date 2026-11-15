from __future__ import annotations

import importlib
import logging
from collections.abc import Callable

import pytest
from tz_ps_models import WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import LoopBody, LoopInput, LoopItem, Output, Var, Workflow

_AMOUNT_STEPS = """\
from tz_ps_workflow import Recovery, step


@step(name="amounts.list_amounts", version=1, recovery=Recovery.RECOMPUTE)
def list_amounts(value: float) -> tuple[float, ...]:
    return (value, value)


@step(name="amounts.add", version=1, recovery=Recovery.RECOMPUTE)
def add(value: float, amount: float) -> float:
    return value + amount
"""


def test_a_run_that_reaches_a_loop_over_a_list_fails_and_logs_that_the_loop_cannot_run(
    install_step_package: Callable[..., None], caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    install_step_package(
        "amount-steps", {"amount_steps": _AMOUNT_STEPS}, {"amounts": "amount_steps"}
    )
    steps = importlib.import_module("amount_steps")
    body = LoopBody().add_step("add", steps.add, LoopInput(), LoopItem())
    workflow = (
        Workflow("amounts")
        .add_variable("start", float)
        .add_step("amounts", steps.list_amounts, Var("start"))
        .add_for_each("each", start=Var("start"), items=Output("amounts"), body=body)
    )

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_workflow"):
        run = get_finished_run(workflow.run(project=RUN_PROJECT, start=1.0))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert "the loop 'each' cannot run" in caplog.text
