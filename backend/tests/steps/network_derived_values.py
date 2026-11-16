from __future__ import annotations

import json

from pytest_bdd import parsers, then, when

from tests.steps.api_client import network_url, put
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _derived_values_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/derived-values"


@when(
    parsers.re(
        r"the derived values of the network are replaced with (?P<derived>\[.*\])"
        r'(?: titled "(?P<title>[^"]+)")?'
        r'(?: if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    derived: str,
    title: str | None,
    label: str | None,
) -> None:
    headers = {} if label is None else {"If-Match": f'"{versions_context.by_label[label]}"'}
    body = {"derived_values": json.loads(derived)} | ({} if title is None else {"title": title})
    lifecycle_context.response = _client(lifecycle_context).put(
        _derived_values_url(), json=body, headers=headers
    )


@when(
    parsers.re(
        r'the derived values of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" are '
        r"replaced with (?P<derived>\[.*\])$"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, derived: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context),
        _derived_values_url(project, network),
        {"derived_values": json.loads(derived)},
    )


@when(parsers.parse("the derived values of the network are sent the body {body}"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context), _derived_values_url(), json.loads(body)
    )


@then(parsers.re(r"the network reports the derived values (?P<derived>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, derived: str) -> None:
    body = _body(lifecycle_context)
    assert body["derived_values"] == json.loads(derived), body


@then(parsers.parse('the results name the version remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body = _body(lifecycle_context)
    assert body["version_id"] == versions_context.by_label[label], body
