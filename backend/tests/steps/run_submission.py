"""The run submission wordings that other features in this folder still use. The steps here
share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

import json

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.support.api_client import network_url, post


@then(parsers.parse("the response is served as {media_type}"))
def _(lifecycle_context: LifecycleContext, media_type: str) -> None:
    assert lifecycle_context.response is not None
    content_type = lifecycle_context.response.headers["content-type"]
    assert content_type.split(";")[0].strip() == media_type, content_type


@then(parsers.parse('the problem title reads "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    assert _body(lifecycle_context)["title"] == title, _body(lifecycle_context)


@when(parsers.parse('a run is submitted for "{project}"/"{network}" with method "{method}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, method: str) -> None:
    response = post(
        _client(lifecycle_context), f"{network_url(project, network)}/runs", {"method": method}
    )
    lifecycle_context.response = response
    if response.status_code == 202:
        lifecycle_context.run_id = response.json()["id"]
        lifecycle_context.run_ids.append(lifecycle_context.run_id)


@when(
    parsers.parse(
        'a run is submitted for "{project}"/"{network}" with method "{method}" '
        "and solve params '{params}'"
    )
)
def _(
    lifecycle_context: LifecycleContext, project: str, network: str, method: str, params: str
) -> None:
    response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/runs",
        {"method": method, "solve_params": json.loads(params)},
    )
    assert response.status_code == 202, response.text
    lifecycle_context.response = response
    lifecycle_context.run_id = response.json()["id"]
    lifecycle_context.run_ids.append(lifecycle_context.run_id)


@then(parsers.parse('the run reads method "{method}"'))
def _(lifecycle_context: LifecycleContext, method: str) -> None:
    assert _body(lifecycle_context)["method"] == method, _body(lifecycle_context)
