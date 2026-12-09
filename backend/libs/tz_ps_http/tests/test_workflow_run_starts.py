"""The fields that start a run of part of a workflow, and the refusals of #1436 decision 7.

The engine's own behaviour is covered by `workflow_run_up_to_a_step.feature` and
`workflow_run_from_a_step.feature`, and `tests/contract/workflow_runs.py` sends real
requests for each refusal. What is covered here is the HTTP layer the route adds:
the body that carries the start, and the problem each refusal answers.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_http.problems import PROBLEM_BY_ERROR
from tz_ps_http.schemas import WorkflowRunCreate
from tz_ps_workflow import (
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunOfAnotherWorkflowError,
    StepKeyNotFoundError,
)


def test_a_body_with_no_start_runs_the_whole_workflow() -> None:
    asked = WorkflowRunCreate()

    assert (asked.up_to, asked.from_run_id, asked.from_step_key) == (None, None, None)


def test_a_body_may_name_the_step_to_stop_after_on_its_own() -> None:
    asked = WorkflowRunCreate(up_to="years/7")

    assert (asked.up_to, asked.from_run_id) == ("years/7", None)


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


@pytest.mark.parametrize(
    ("error", "status", "slug"),
    [
        (StepKeyNotFoundError, 422, "step-key-not-found"),
        (EarlierRunOfAnotherWorkflowError, 422, "earlier-run-of-another-workflow"),
        (EarlierRunNotEndedError, 409, "earlier-run-not-ended"),
        (EarlierOutputNotFoundError, 422, "earlier-output-not-found"),
    ],
)
def test_each_refusal_of_a_run_from_a_step_answers_its_own_problem(
    error: type[Exception], status: int, slug: str
) -> None:
    problem = PROBLEM_BY_ERROR[error]

    assert (problem.status, problem.slug) == (status, slug)


def test_solve_params_left_out_is_not_the_same_as_an_empty_object() -> None:
    """A run from a step reuses the earlier run's solve params when the engine is given
    ``None``. A default of ``{}`` would clear them, and the body could not ask to reuse."""
    assert WorkflowRunCreate().solve_params is None
    assert WorkflowRunCreate(solve_params={}).solve_params == {}


def test_a_value_may_not_be_named_up_to() -> None:
    """The route expands `values` as keywords beside `up_to`, so a value of that name would
    collide and raise TypeError. The reserved set grew with the field."""
    with pytest.raises(ValidationError):
        WorkflowRunCreate(values={"up_to": "years/7"})


def test_the_four_body_fields_that_may_be_null_are_typed_for_it() -> None:
    """OpenAPI 3.1 has no `nullable` keyword, so a schema that means null says so in its
    type. These four accept null, and the generated client must say `| null`."""
    asked = WorkflowRunCreate(solve_params=None, up_to=None, from_run_id=None, from_step_key=None)

    assert (asked.solve_params, asked.up_to) == (None, None)
