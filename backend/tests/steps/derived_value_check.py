from __future__ import annotations

import json

from pytest_bdd import parsers, then, when

from tests.steps.api_client import network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


def _check_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/derived-values:check"


@when(
    parsers.re(
        r"the derived values (?P<derived>\[.*\]) are checked against "
        r'(?:the network|network "(?P<network>[^"]+)" of "(?P<project>[^"]+)")$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    derived: str,
    network: str | None,
    project: str | None,
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        _check_url(project or "acme", network or "baseline"),
        {"derived_values": json.loads(derived)},
    )


@then("the derived values check reports")
def _(lifecycle_context: LifecycleContext, docstring: str) -> None:
    body = _body(lifecycle_context)
    assert body == json.loads(docstring), body


@then(parsers.parse('the derived values check refuses "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["derived_values"][0]["problems"]
    expected = {"severity": "error", "message": message, "position": position, "end": end}
    assert problems == [expected], problems


@then(parsers.parse('the derived values check warns "{message}" from {position:d} to {end:d}'))
def _(lifecycle_context: LifecycleContext, message: str, position: int, end: int) -> None:
    problems = _body(lifecycle_context)["derived_values"][0]["problems"]
    expected = {"severity": "warning", "message": message, "position": position, "end": end}
    assert problems == [expected], problems
