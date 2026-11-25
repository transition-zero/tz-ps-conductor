"""The run detail wordings that other features in this folder still use. The steps here
share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

from pytest_bdd import then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then("the run reports no objective and no solve time")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (None, None), run
