from __future__ import annotations

import json
import re
from typing import Any

from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import get, network_url, patch_bytes, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client

_LABEL = re.compile(r'(?P<key>[\w-]+) "(?P<name>[^"]+)" at (?P<weight>[\d.]+)')
_SCENARIOS = r"(?P<labels>[\w-]+ \".+? at [\d.]+)"
_REMOVING = r'(?:, removing "(?P<removed>[^"]+)")?$'


def _build_scenarios(labels: str) -> dict[str, Any]:
    found = [matched.groupdict() for matched in _LABEL.finditer(labels)]
    return {
        "name": "scenario",
        "labels": [{"key": label["key"], "name": label["name"]} for label in found],
        "data": {"weight": [float(label["weight"]) for label in found]},
    }


def _build_dimensions_body(labels: str, removed: str | None) -> dict[str, Any]:
    body: dict[str, Any] = {"dimensions": [_build_scenarios(labels)]}
    if removed is not None:
        body["removed_labels"] = {"scenario": [removed]}
    return body


@given(
    parsers.re(rf"the stochastic scenarios of the network are written as {_SCENARIOS}{_REMOVING}")
)
@when(
    parsers.re(rf"the stochastic scenarios of the network are written as {_SCENARIOS}{_REMOVING}")
)
def _(lifecycle_context: LifecycleContext, labels: str, removed: str | None) -> None:
    client = _client(lifecycle_context)
    current = get(client, network_url()).json()["version_id"]
    lifecycle_context.response = client.put(
        f"{network_url()}/dimensions",
        json=_build_dimensions_body(labels, removed),
        headers={"If-Match": f'"{current}"'},
    )


@when(
    parsers.re(rf"the stochastic scenarios of the network are checked as {_SCENARIOS}{_REMOVING}")
)
def _(lifecycle_context: LifecycleContext, labels: str, removed: str | None) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        f"{network_url()}/dimensions:check",
        _build_dimensions_body(labels, removed),
    )


@given(
    parsers.parse('generator "{name}" holds the series member "{member}" of {values}'),
)
def _(lifecycle_context: LifecycleContext, name: str, member: str, values: str) -> None:
    series = {"generators": {member: {name: json.loads(values)}}}
    written = patch_bytes(
        _client(lifecycle_context),
        f"{network_url()}/series",
        json.dumps(series).encode("utf-8"),
        "application/json",
    )
    assert written.status_code == 200, written.json()


@then(parsers.re(rf"the network reports the stochastic scenarios {_SCENARIOS}$"))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    body = _body(lifecycle_context)
    assert body.get("dimensions") == [_build_scenarios(labels)], body


@then("the network reports no dimension")
def _(lifecycle_context: LifecycleContext) -> None:
    assert "dimensions" not in _body(lifecycle_context)


@then("the check reports no problem")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == 200, _body(lifecycle_context)
    assert _body(lifecycle_context)["problems"] == []


@then(parsers.parse('the check counts {count:d} member of the label "{key}"'))
def _(lifecycle_context: LifecycleContext, count: int, key: str) -> None:
    assert _body(lifecycle_context)["removed_labels"] == [
        {"dimension": "scenario", "key": key, "member_count": count}
    ]


@then(parsers.parse("the generators hold the series {attributes}"))
def _(lifecycle_context: LifecycleContext, attributes: str) -> None:
    index = get(_client(lifecycle_context), f"{network_url()}/series:index").json()["series"]
    assert sorted(index.get("generators", {})) == sorted(json.loads(attributes)), index
