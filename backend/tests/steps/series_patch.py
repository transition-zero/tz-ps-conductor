"""The steps here share ``lifecycle_context`` with api_lifecycle.py rather than keeping
a context of their own, because the scenarios reuse its wordings for starting the API,
polling a run and reading a problem document, and one wording may be defined once across
the whole suite.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

from pytest_bdd import given, parsers, then, when
from tz_ps_durable_runner import get_figures_backfill_result, submit_figures_backfill
from tz_ps_models import UNASSIGNED_PROJECT_TOKEN, ObjectKey, SeriesIdentity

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


class ClientWentAwayError(RuntimeError):
    """Raised out of the body a scenario sends, so the request ends part way through."""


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
    media_type: str = JSON_MEDIA_TYPE,
    project: str = "acme",
    network: str = "baseline",
) -> None:
    context.response = patch_bytes(
        _client(context),
        f"{network_url(project, network)}/series",
        _build_body(series),
        media_type,
    )


def _values(first: str, second: str | None) -> tuple[float, ...]:
    return (float(first),) if second is None else (float(first), float(second))


@given(parsers.parse('project "{project}" holds network "{network}" over 2 timesteps'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    create_project(_client(lifecycle_context), project)
    _create_dispatch_network(lifecycle_context, project, network)


@given(parsers.parse('project "{project}" holds network "{network}" over the timesteps {labels}'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, labels: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network, timesteps=json.loads(labels))
    lifecycle_context.component_responses = add_components(
        client, build_component_bodies(SINGLE_SNAPSHOT_DISPATCH), project, network
    )


@given(parsers.parse('the unassigned project holds network "{network}" over 2 timesteps'))
def _(lifecycle_context: LifecycleContext, network: str) -> None:
    _create_dispatch_network(lifecycle_context, UNASSIGNED_PROJECT_TOKEN, network)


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


@when(
    parsers.parse(
        'a {attribute} of {first} then {second} is uploaded for {kind} "{name}" as "{media_type}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    attribute: str,
    first: str,
    second: str,
    kind: str,
    name: str,
    media_type: str,
) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: _values(first, second)}, media_type)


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


@when(parsers.parse('the {attribute} series of {kind} "{name}" is removed with null'))
def _(lifecycle_context: LifecycleContext, attribute: str, kind: str, name: str) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: None})


@when(parsers.parse('the {attribute} series of {kind} "{name}" is removed with an empty list'))
def _(lifecycle_context: LifecycleContext, attribute: str, kind: str, name: str) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: ()})


@when(
    parsers.parse(
        'a {attribute} of {first} then {second} is uploaded to project "{project}" '
        'for {kind} "{name}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    attribute: str,
    first: str,
    second: str,
    kind: str,
    name: str,
    project: str,
) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: _values(first, second)}, project=project)


@when(parsers.parse('a {attribute} of {first} is uploaded for {kind} "{name}"'))
def _(
    lifecycle_context: LifecycleContext, attribute: str, first: str, kind: str, name: str
) -> None:
    identity = SeriesIdentity(_COMPONENT_TYPE_BY_KIND[kind], name, attribute)
    _send_series_patch(lifecycle_context, {identity: _values(first, None)})


@when(parsers.parse("the series change {body} is sent"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    _send_raw_body(lifecycle_context, body.encode("utf-8"))


@when("an empty body is sent as the series change")
def _(lifecycle_context: LifecycleContext) -> None:
    _send_raw_body(lifecycle_context, b"")


@when(parsers.re(r'the series change (?P<body>.+) is sent with "(?P<query>[^"]*)"$'))
def _(lifecycle_context: LifecycleContext, body: str, query: str) -> None:
    _send_raw_body(lifecycle_context, body.encode("utf-8"), query)


def _send_raw_body(context: LifecycleContext, body: bytes, query: str = "") -> None:
    url = f"{network_url('acme', 'baseline')}/series"
    context.response = patch_bytes(
        _client(context), f"{url}?{query}" if query else url, body, JSON_MEDIA_TYPE
    )


@when("the client stops sending the body part way through")
def _(lifecycle_context: LifecycleContext) -> None:
    """The route must leave nothing behind when the body never arrives whole."""

    def _abandoned() -> Iterator[bytes]:
        yield b'{"generators": {"p_max_pu": '
        raise ClientWentAwayError

    lifecycle_context.response = patch_bytes(
        _client(lifecycle_context),
        f"{network_url('acme', 'baseline')}/series",
        _abandoned(),
        JSON_MEDIA_TYPE,
    )


@then("the change answers a version the network did not hold before")
def _(lifecycle_context: LifecycleContext) -> None:
    written = _body(lifecycle_context)["version_id"]
    assert written, _body(lifecycle_context)
    assert written != lifecycle_context.version_id
    assert _fetch_network(lifecycle_context)["version_id"] == written


@then(parsers.parse('the change answers a version of network "{network}" in project "{project}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    written = _body(lifecycle_context)["version_id"]
    assert written, _body(lifecycle_context)
    assert _fetch_network(lifecycle_context, project, network)["version_id"] == written


@then(parsers.parse('the refusal names the series "{identity}"'))
def _(lifecycle_context: LifecycleContext, identity: str) -> None:
    body = _body(lifecycle_context)
    assert [error["location"] for error in body["errors"]] == [identity], body


@then(parsers.parse('the refusal says "{wording}"'))
def _(lifecycle_context: LifecycleContext, wording: str) -> None:
    body = _body(lifecycle_context)
    assert any(wording in error["message"] for error in body["errors"]), body


@then("the network is still at the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    assert _fetch_network(lifecycle_context)["version_id"] == lifecycle_context.version_id


@then("the network is no longer at the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    assert _fetch_network(lifecycle_context)["version_id"] != lifecycle_context.version_id


@then(parsers.parse('the {kind} body for "{name}" carries a {attribute} of {value:g}'))
def _(
    lifecycle_context: LifecycleContext, kind: str, name: str, attribute: str, value: float
) -> None:
    held = _fetch_component_body(lifecycle_context, kind, name)
    assert held.get(attribute) == value, held


@then(parsers.parse('the {kind} body for "{name}" carries no {attribute}'))
def _(lifecycle_context: LifecycleContext, kind: str, name: str, attribute: str) -> None:
    held = _fetch_component_body(lifecycle_context, kind, name)
    assert attribute not in held, held


def _fetch_component_body(context: LifecycleContext, kind: str, name: str) -> dict[str, Any]:
    token = URL_TOKENS[_COMPONENT_TYPE_BY_KIND[kind]]
    listed = get(_client(context), f"{network_url('acme', 'baseline')}/components/{token}").json()
    return next(component for component in listed["items"] if component["name"] == name)


@then("the object store holds no staged object")
def _(lifecycle_context: LifecycleContext) -> None:
    # The figures job the app queues at start-up stages its own reads under the same
    # prefix while it runs. Its queue runs one job at a time, so once a job submitted now
    # has ended, every job queued before it has ended too and discarded what it staged.
    get_figures_backfill_result(submit_figures_backfill())
    held = list(get_object_store().iterate_keys_under(ObjectKey(STAGING_KEY_PREFIX)))
    assert held == [], held


@when("the network's versions are counted")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.version_count = _count_versions(lifecycle_context)


def _count_versions(context: LifecycleContext) -> int:
    listed = get(_client(context), f"{network_url('acme', 'baseline')}/versions").json()
    return len(listed["items"])


@when(parsers.parse("the series change {body} is sent at the remembered version"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).patch(
        f"{network_url('acme', 'baseline')}/series",
        content=body.encode("utf-8"),
        headers={
            "Content-Type": JSON_MEDIA_TYPE,
            "If-Match": f'"{lifecycle_context.version_id}"',
        },
    )


@then("the change answers the remembered version, not created, with its ETag")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert lifecycle_context.response is not None
    etag = lifecycle_context.response.headers.get("ETag")
    remembered = lifecycle_context.version_id
    assert (body["version_id"], body["created"], etag) == (remembered, False, f'"{remembered}"')
    assert _fetch_network(lifecycle_context)["version_id"] == remembered


@then("the change answers a created version whose parent is the remembered one")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["created"], body["parent_version_id"]) == (True, lifecycle_context.version_id)


@then(parsers.parse("the change names as {verdict}: {series}"))
def _(lifecycle_context: LifecycleContext, verdict: str, series: str) -> None:
    named = [
        f"{entry['type']}.{entry['component']}.{entry['attribute']}"
        for entry in _body(lifecycle_context)[verdict]
    ]
    expected = [] if series == "nothing" else series.split(", ")
    assert named == expected, _body(lifecycle_context)


@then("the network holds as many versions as were counted")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _count_versions(lifecycle_context) == lifecycle_context.version_count


@then("the network holds one version more than were counted")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _count_versions(lifecycle_context) == lifecycle_context.version_count + 1


@then(parsers.parse('the {token} series {attribute} of "{name}" reads {first} then {second}'))
def _(
    lifecycle_context: LifecycleContext,
    token: str,
    attribute: str,
    name: str,
    first: str,
    second: str,
) -> None:
    url = f"{network_url('acme', 'baseline')}/series/{token}/{attribute}/{name}"
    held = get(_client(lifecycle_context), url).json()
    assert held["values"] == [float(first), float(second)], held


@then(parsers.parse('the network reports status "{status}"'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    assert _body(lifecycle_context)["status"] == status, _body(lifecycle_context)


@then("the change answers the network's current version, not created")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["created"] is False, body
    assert body["version_id"] == _fetch_network(lifecycle_context)["version_id"]
    assert body["version_id"] != lifecycle_context.version_id
