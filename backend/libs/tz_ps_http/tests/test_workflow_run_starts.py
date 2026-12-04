"""The rules the body of a start carries for running part of a workflow.

The status code and the problem slug of each refusal are in `tests/contract/workflow_runs.py`,
which sends real requests. The engine's own behaviour is covered by
`workflow_run_up_to_a_step.feature` and `workflow_run_from_a_step.feature`.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_http.schemas import WorkflowRunCreate


def test_a_body_names_the_earlier_run_and_the_step_it_starts_from_together() -> None:
    asked = WorkflowRunCreate(from_run_id="run-1", from_step_key="years/8")

    assert (asked.from_run_id, asked.from_step_key) == ("run-1", "years/8")


@pytest.mark.parametrize(
    "given",
    [
        pytest.param({"from_run_id": "run-1"}, id="the run without the step"),
        pytest.param({"from_step_key": "years/8"}, id="the step without the run"),
    ],
)
def test_one_of_the_earlier_run_and_its_step_without_the_other_is_refused(
    given: dict[str, str],
) -> None:
    with pytest.raises(ValidationError, match="given together or not at all"):
        WorkflowRunCreate.model_validate(given)


def test_solve_params_left_out_is_not_the_same_as_an_empty_object() -> None:
    """A run from a step reuses the earlier run's solve params when the engine is given
    ``None``. A default of ``{}`` would clear them, and the body could not ask to reuse."""
    assert WorkflowRunCreate().solve_params is None
    assert WorkflowRunCreate(solve_params={}).solve_params == {}


def test_a_value_may_not_be_named_up_to() -> None:
    """The route expands `values` as keywords beside `up_to`, so a value of that name would
    collide and raise TypeError."""
    with pytest.raises(ValidationError):
        WorkflowRunCreate(values={"up_to": "years/7"})
