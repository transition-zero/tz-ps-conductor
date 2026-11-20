from __future__ import annotations

import json

from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.support.api_client import network_url, post


def _constraints_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/constraints"


@when(
    parsers.re(
        r"the constraints of the network are replaced with (?P<constraints>\[.*\])"
        r'(?: titled "(?P<title>[^"]+)")?'
        r'(?: if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    constraints: str,
    title: str | None,
    label: str | None,
) -> None:
    headers = {} if label is None else {"If-Match": f'"{versions_context.by_label[label]}"'}
    body = {"constraints": json.loads(constraints)} | ({} if title is None else {"title": title})
    response: Response = _client(lifecycle_context).put(
        _constraints_url(), json=body, headers=headers
    )
    lifecycle_context.response = response


@when(parsers.re(r"the constraints (?P<constraints>\[.*\]) are checked against the network$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        f"{_constraints_url()}:check",
        {"constraints": json.loads(constraints)},
    )


@then("the check reports")
def _(lifecycle_context: LifecycleContext, docstring: str) -> None:
    body = _body(lifecycle_context)
    assert body == json.loads(docstring), body


@then(parsers.parse('the check warns "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["constraints"][0]["problems"]
    expected = {"severity": "warning", "message": message, "position": position, "end": end}
    assert problems == [expected], problems


@then(parsers.parse('the refusal locates "{location}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, location: str, position: int, end: int) -> None:
    errors = _body(lifecycle_context)["errors"]
    assert [(error["location"], error.get("position"), error.get("end")) for error in errors] == [
        (location, position, end)
    ], errors
