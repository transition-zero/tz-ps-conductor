"""The steps here share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json
from typing import Any

from pytest_bdd import given, parsers, then, when
from tz_ps_models import NetworkKey

from tests.steps.api_client import components_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor.dependencies import get_warehouse


@given(parsers.parse('network "{network}" of "{project}" is given {body} below HTTP'))
def _(network: str, project: str, body: str) -> None:
    """No route saves a required reference that names nothing, so it is written to the
    warehouse directly."""
    networks = get_warehouse().networks
    key = NetworkKey(project=project, name=network)
    held = networks.get_version(key)
    model = held.network
    model.set_components([*model.components, model.framework.build_component(json.loads(body))])
    networks.update(key, model, "dangling", parent_version_id=held.version.version_id)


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


@then(parsers.parse('the write\'s warning names "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    (warning,) = _body(lifecycle_context)["warnings"]
    assert text in warning["message"], warning
