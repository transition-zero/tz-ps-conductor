from __future__ import annotations

from pytest_bdd import when

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _client


@when("the run's log is read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}/log"
    )
