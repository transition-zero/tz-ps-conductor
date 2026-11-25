from __future__ import annotations

import json
from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@when(parsers.parse('{body} is posted to "{segment}" of "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext, body: str, segment: str, project: str, network: str
) -> None:
    response = post(
        _client(lifecycle_context), components_url(segment, project, network), json.loads(body)
    )
    assert response.status_code == 201, response.text


@then("the delete answers no component and no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert set(body) == {"version_id", "component", "warnings", "removed"}, body
    assert body["component"] is None, body
    assert body["warnings"] == [], body
