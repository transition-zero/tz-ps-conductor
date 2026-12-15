"""The reserved run keywords must match what a run call actually takes.

Three defects came from one cause: a keyword was added to a run call and a guard that
reserves those names was not told. `idempotency_key` was missed twice, once for workflow
variable names and once for HTTP body keys, and milestone 2's `up_to` was missed again.
Each time the symptom was a TypeError, which reaches a client as a 500.

The sets stay written out rather than read from the signatures at run time, because mutmut
wraps functions and changes what a signature reports. This test reads the signatures
instead, so a new keyword fails here with the name to add.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_http.schemas import _RUN_KEYWORDS as HTTP_KEYWORDS
from tz_ps_workflow import StoredWorkflow, Workflow
from tz_ps_workflow._names import _RUN_KEYWORDS as WORKFLOW_KEYWORDS


def _read_keywords(call: Callable[..., Any]) -> set[str]:
    return {
        name
        for name, parameter in inspect.signature(call).parameters.items()
        if parameter.kind is inspect.Parameter.KEYWORD_ONLY
    } | _read_bound_name(call)


def _read_bound_name(call: Callable[..., Any]) -> set[str]:
    """A first parameter that a caller can pass by name collides with a keyword of that name
    exactly as a keyword-only parameter's name does. A run call takes the workflow
    positionally, so it reserves nothing, and this guard fails for a call that drops the
    positional-only marker."""
    first = next(iter(inspect.signature(call).parameters.values()), None)
    if first is None or first.kind is inspect.Parameter.POSITIONAL_ONLY:
        return set()
    return {first.name}


@pytest.mark.inspects_code
def test_the_workflow_guard_reserves_every_keyword_a_run_call_takes() -> None:
    """A variable of one of these names would collide with the keyword and raise TypeError."""
    taken = _read_keywords(Workflow.run) | _read_keywords(StoredWorkflow.run)

    assert taken <= set(WORKFLOW_KEYWORDS), (
        f"add {sorted(taken - set(WORKFLOW_KEYWORDS))} to _RUN_KEYWORDS in tz_ps_workflow/_names.py"
    )


@pytest.mark.inspects_code
def test_the_http_guard_reserves_every_keyword_the_route_passes() -> None:
    """The route expands the body's values as keywords beside these, so a body key of one of
    these names collides. `project` is not among them: the route takes it from the path."""
    taken = _read_keywords(StoredWorkflow.run)

    assert taken <= set(HTTP_KEYWORDS), (
        f"add {sorted(taken - set(HTTP_KEYWORDS))} to _RUN_KEYWORDS in tz_ps_http/schemas.py"
    )
