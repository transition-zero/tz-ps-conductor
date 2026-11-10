from __future__ import annotations

from pytest_bdd import then

from tests.steps.api_lifecycle import LifecycleContext, _body


@then("the network names the run as the source of its results")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.run_id, "no run was submitted, so this test proves nothing"
    assert _body(lifecycle_context)["results_run_id"] == lifecycle_context.run_id


@then("the network names no run as the source of its results")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["results_run_id"] is None
