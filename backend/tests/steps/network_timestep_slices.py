from __future__ import annotations

import json

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import network_url


@when(parsers.re(r"the timesteps of the network are sliced to keep (?P<keep>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, keep: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        f"{network_url('acme', 'baseline')}/timesteps:slice", json={"keep": json.loads(keep)}
    )


@then(parsers.parse('the body reports status "{status}"'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    assert _body(lifecycle_context)["status"] == status, _body(lifecycle_context)
