"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
from typing import Any

from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext

MERGE_PATCH_MEDIA_TYPE = "application/merge-patch+json"


def _send_patch(
    context: LifecycleContext,
    path: str,
    project: str,
    network: str,
    body: str,
    media_type: str = MERGE_PATCH_MEDIA_TYPE,
    if_match: str | None = None,
) -> None:
    headers = {"Content-Type": media_type}
    if if_match is not None:
        headers["If-Match"] = f'"{if_match}"'
    response: Response = _client(context).patch(
        components_url(path, project, network), content=body.encode("utf-8"), headers=headers
    )
    context.response = response


@when(parsers.parse('"{path}" of "{project}"/"{network}" is patched with {body}'))
def _(
    lifecycle_context: LifecycleContext, path: str, project: str, network: str, body: str
) -> None:
    _send_patch(lifecycle_context, path, project, network, body)


@when(parsers.parse('"{path}" of "{project}"/"{network}" is patched as "{media_type}" with {body}'))
def _(
    lifecycle_context: LifecycleContext,
    path: str,
    project: str,
    network: str,
    media_type: str,
    body: str,
) -> None:
    _send_patch(lifecycle_context, path, project, network, body, media_type=media_type)


@when(
    parsers.parse(
        '"{path}" of "{project}"/"{network}" is patched, '
        'if it is still at version "{label}", with {body}'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    project: str,
    network: str,
    label: str,
    body: str,
) -> None:
    _send_patch(
        lifecycle_context,
        path,
        project,
        network,
        body,
        if_match=versions_context.by_label[label],
    )


def _as_comparable(value: Any) -> Any:
    """A curve's breakpoints are JSON keys, so ``"100"`` and ``"100.0"`` name one."""
    if isinstance(value, dict):
        return {float(key): held for key, held in value.items()}
    return value


@then(parsers.parse('the component carries "{attribute}" as {value}'))
def _(lifecycle_context: LifecycleContext, attribute: str, value: str) -> None:
    component: Any = _body(lifecycle_context)["component"]
    assert attribute in component, component
    assert _as_comparable(component[attribute]) == _as_comparable(json.loads(value)), component


@then(parsers.parse('the component carries no "{attribute}"'))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    component: Any = _body(lifecycle_context)["component"]
    assert attribute not in component, component
