"""The steps here share ``lifecycle_context`` with api_lifecycle.py rather than keeping
a context of their own, because the scenarios reuse its wordings for starting the API,
polling a run and reading a problem document, and one wording may be defined once across
the whole suite.
"""

from __future__ import annotations

import json
from typing import Any

from pytest_bdd import given, parsers, then, when
from tz_ps_models import ObjectKey, SeriesIdentity

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH
from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    URL_TOKENS,
    add_components,
    build_component_bodies,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor.dependencies import get_object_store
from tz_ps_conductor.series_patch import STAGING_KEY_PREFIX

TWO_TIMESTEPS = ("t0", "t1")


_COMPONENT_TYPE_BY_KIND = {"load": "Load", "generator": "Generator"}
"""The singular a scenario writes, and the component type the body is keyed against."""


def _build_body(series: dict[SeriesIdentity, tuple[float, ...] | None]) -> bytes:
    """The wire shape: url token, then attribute, then component name, then the series."""
    body: dict[str, dict[str, dict[str, tuple[float, ...] | None]]] = {}
    for (component_type, component_name, attribute), values in series.items():
        token = URL_TOKENS[component_type]
        body.setdefault(token, {}).setdefault(attribute, {})[component_name] = values
    return json.dumps(body).encode("utf-8")


def _send_series_patch(
    context: LifecycleContext,
    series: dict[SeriesIdentity, tuple[float, ...] | None],
) -> None:
    context.response = patch_bytes(
        _client(context),
        f"{network_url('acme', 'baseline')}/series",
        _build_body(series),
        JSON_MEDIA_TYPE,
    )


def _values(first: str, second: str | None) -> tuple[float, ...]:
    return (float(first),) if second is None else (float(first), float(second))


@given(parsers.parse('project "{project}" holds network "{network}" over 2 timesteps'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    create_project(_client(lifecycle_context), project)
    _create_dispatch_network(lifecycle_context, project, network)


def _create_dispatch_network(context: LifecycleContext, project: str, network: str) -> None:
    client = _client(context)
    create_network(client, project, network, timesteps=TWO_TIMESTEPS)
    context.component_responses = add_components(
        client, build_component_bodies(SINGLE_SNAPSHOT_DISPATCH), project, network
    )


@given("the network's current version is remembered")
@when("the network's current version is remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.version_id = _fetch_network(lifecycle_context)["version_id"]


def _fetch_network(
    context: LifecycleContext, project: str = "acme", network: str = "baseline"
) -> Any:
    return get(_client(context), network_url(project, network)).json()


@when(parsers.parse('a {attribute} of {first} then {second} is uploaded for {kind} "{name}"'))
def _(
    lifecycle_context: LifecycleContext,
    attribute: str,
    first: str,
    second: str,
    kind: str,
    name: str,
) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: _values(first, second)})


@then("the change answers a version the network did not hold before")
def _(lifecycle_context: LifecycleContext) -> None:
    written = _body(lifecycle_context)["version_id"]
    assert written, _body(lifecycle_context)
    assert written != lifecycle_context.version_id
    assert _fetch_network(lifecycle_context)["version_id"] == written


@then(parsers.parse('the refusal says "{wording}"'))
def _(lifecycle_context: LifecycleContext, wording: str) -> None:
    body = _body(lifecycle_context)
    assert any(wording in error["message"] for error in body["errors"]), body


@then("the network is still at the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    assert _fetch_network(lifecycle_context)["version_id"] == lifecycle_context.version_id


@then("the object store holds no staged object")
def _(lifecycle_context: LifecycleContext) -> None:
    held = list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))
    assert held == [], held


@then(parsers.parse('the network reports status "{status}"'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    assert _body(lifecycle_context)["status"] == status, _body(lifecycle_context)
