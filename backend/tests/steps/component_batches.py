from __future__ import annotations

import json

from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import network_url


def _send_batch(context: LifecycleContext, body: str, project: str, network: str) -> None:
    response: Response = _client(context).post(
        f"{network_url(project, network)}/components:batch",
        content=body.encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    context.response = response


@when(
    parsers.re(r'(?P<body>\{.*\}) is sent as a batch to "(?P<project>[^"]+)"/"(?P<network>[^"]+)"$')
)
def _(lifecycle_context: LifecycleContext, body: str, project: str, network: str) -> None:
    _send_batch(lifecycle_context, body, project, network)


@when(
    parsers.re(
        r'"(?P<path>[^"]+)" of "(?P<project>[^"]+)"/"(?P<network>[^"]+)" is updated in a batch '
        r"with (?P<patch>\{.*\})$"
    )
)
def _(
    lifecycle_context: LifecycleContext, path: str, project: str, network: str, patch: str
) -> None:
    url_token, name = path.split("/", 1)
    operation = {"op": "update", "type": url_token, "name": name, "body": json.loads(patch)}
    _send_batch(lifecycle_context, json.dumps({"operations": [operation]}), project, network)


@then(parsers.parse('the problem detail reads "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    assert _body(lifecycle_context)["detail"] == text, _body(lifecycle_context)["detail"]
