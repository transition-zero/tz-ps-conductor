"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json
from typing import Any

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@when(parsers.parse('{body} is sent to "{segment}" of "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext, body: str, segment: str, project: str, network: str
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context), components_url(segment, project, network), json.loads(body)
    )


@then(parsers.parse('the write warns "{slug}" at "{location}"'))
def _(lifecycle_context: LifecycleContext, slug: str, location: str) -> None:
    body: Any = _body(lifecycle_context)
    assert [(warning["type"], warning["location"]) for warning in body["warnings"]] == [
        (slug, location)
    ], body


@then("the write answers no warnings")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert body["warnings"] == [], body
