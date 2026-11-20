"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
from typing import Any

from fastapi.testclient import TestClient
from httpx2 import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import JSON_MEDIA_TYPE, components_url, get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _quote(version_id: str) -> str:
    return f'"{version_id}"'


def _post_bus(client: TestClient, project: str, network: str, bus: str, if_match: str) -> Response:
    response: Response = client.post(
        components_url("buses", project, network),
        json={"component_type": "Bus", "name": bus},
        headers={"If-Match": if_match},
    )
    return response


def _patch_load_series(client: TestClient, values: list[float], if_match: str) -> Response:
    body = json.dumps({"loads": {"p_set": {"demand": values}}}).encode("utf-8")
    response: Response = client.patch(
        f"{network_url('acme', 'baseline')}/series",
        content=body,
        headers={"Content-Type": JSON_MEDIA_TYPE, "If-Match": if_match},
    )
    return response


@when(
    parsers.parse(
        'bus "{bus}" is added to "{project}"/"{network}" if it is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    bus: str,
    project: str,
    network: str,
    label: str,
) -> None:
    if_match = _quote(versions_context.by_label[label])
    lifecycle_context.response = _post_bus(
        _client(lifecycle_context), project, network, bus, if_match
    )


@when(
    parsers.parse(
        'bus "{bus}" is added to "{project}"/"{network}" with the If-Match header {value}'
    )
)
def _(
    lifecycle_context: LifecycleContext, bus: str, project: str, network: str, value: str
) -> None:
    lifecycle_context.response = _post_bus(_client(lifecycle_context), project, network, bus, value)


@when(
    parsers.parse(
        'load "demand" is given a p_set of {first:f} then {second:f} '
        'if it is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    first: float,
    second: float,
    label: str,
) -> None:
    if_match = _quote(versions_context.by_label[label])
    lifecycle_context.response = _patch_load_series(
        _client(lifecycle_context), [first, second], if_match
    )


@then(parsers.parse('the ETag names the current version of network "{network}" of "{project}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    assert lifecycle_context.response is not None
    etag = lifecycle_context.response.headers.get("ETag")
    current: Any = get(_client(lifecycle_context), network_url(project, network)).json()
    assert etag == _quote(current["version_id"]), (etag, current)


@then("the refusal names the If-Match header as the field that failed")
def _(lifecycle_context: LifecycleContext) -> None:
    body: Any = _body(lifecycle_context)
    assert [error["location"] for error in body["errors"]] == ["header.if-match"], body


@then("the ETag names the version the body reports")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    body: Any = _body(lifecycle_context)
    assert lifecycle_context.response.headers.get("ETag") == _quote(body["version_id"]), (
        lifecycle_context.response.headers,
        body,
    )


@when(
    parsers.parse(
        'a run of "{project}"/"{network}" is submitted if it is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    project: str,
    network: str,
    label: str,
) -> None:
    response: Response = _client(lifecycle_context).post(
        f"{network_url(project, network)}/runs",
        headers={"If-Match": _quote(versions_context.by_label[label])},
    )
    lifecycle_context.response = response


@then(parsers.parse('the run\'s network names the version remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["network"]["version_id"] == versions_context.by_label[label], body
