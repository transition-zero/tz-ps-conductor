from __future__ import annotations

import json
from typing import Any

from httpx2 import Response
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    create_network,
    create_project,
    network_url,
    patch_bytes,
    post,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tests.steps.series_patch import TWO_TIMESTEPS


def _timesteps_url(project: str = "acme", network: str = "baseline") -> str:
    return f"{network_url(project, network)}/timesteps"


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" over 2 timesteps with {count:d} load series'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, count: int) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network, timesteps=TWO_TIMESTEPS)
    names = [f"load_{index:02d}" for index in range(count)]
    operations: list[dict[str, Any]] = [{"op": "create", "type": "buses", "name": "zone_1"}]
    operations += [
        {"op": "create", "type": "loads", "name": name, "body": {"bus": "zone_1"}} for name in names
    ]
    batched = post(
        client,
        f"{network_url(project, network)}/components:batch",
        {"operations": operations},
    )
    assert batched.status_code == 200, batched.json()
    series = {"loads": {"p_set": {name: [1.0, 2.0] for name in names}}}
    written = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(series).encode("utf-8"),
        "application/json",
    )
    assert written.status_code == 200, written.json()


@when(
    parsers.re(
        r"the timesteps of the network are replaced with (?P<axis>\[.*\])"
        r'(?: titled "(?P<title>[^"]+)")?'
        r'(?: if it is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    axis: str,
    title: str | None,
    label: str | None,
) -> None:
    headers = {} if label is None else {"If-Match": f'"{versions_context.by_label[label]}"'}
    body = {"timesteps": json.loads(axis)} | ({} if title is None else {"title": title})
    response: Response = _client(lifecycle_context).put(
        _timesteps_url(), json=body, headers=headers
    )
    lifecycle_context.response = response


@when(
    parsers.re(
        r'the timesteps of network "(?P<network>[^"]+)" of "(?P<project>[^"]+)" are replaced '
        r"with (?P<axis>\[.*\])$"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, axis: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context),
        _timesteps_url(project, network),
        {"timesteps": json.loads(axis)},
    )


@when(parsers.parse("the timesteps of the network are sent the body {body}"))
def _(lifecycle_context: LifecycleContext, body: str) -> None:
    lifecycle_context.response = put(_client(lifecycle_context), _timesteps_url(), json.loads(body))


@then(parsers.re(r"the network reports the timesteps (?P<axis>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, axis: str) -> None:
    body = _body(lifecycle_context)
    assert body["timesteps"] == json.loads(axis), body


@then("the body names the version that was remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    assert _body(lifecycle_context)["version_id"] == lifecycle_context.version_id


@then(parsers.parse("the refusal lists {count:d} series, each a load's p_set"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    errors = _body(lifecycle_context)["errors"]
    locations = [error["location"] for error in errors]
    assert len(locations) == count, locations
    assert len(set(locations)) == count, locations
    assert all(
        location.startswith("Load.load_") and location.endswith(".p_set") for location in locations
    ), locations


@then(parsers.parse('the problem detail says "{text}"'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    detail = _body(lifecycle_context)["detail"]
    assert text in detail, detail
