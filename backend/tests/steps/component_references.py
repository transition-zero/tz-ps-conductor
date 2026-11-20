"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json

from pytest_bdd import parsers, when

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.api_client import components_url, post


@when(parsers.parse('{body} is sent to "{segment}" of "{project}"/"{network}"'))
def _(
    lifecycle_context: LifecycleContext, body: str, segment: str, project: str, network: str
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context), components_url(segment, project, network), json.loads(body)
    )
