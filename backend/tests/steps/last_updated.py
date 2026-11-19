from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import get, network_url
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext


def _listed(context: LifecycleContext, name: str, project: str | None = None) -> Any:
    items = _body(context)["items"]
    found = [
        item for item in items if item["name"] == name and project in (None, item.get("project"))
    ]
    assert found, f"no listed item is named {name}: {items}"
    return found[0]


def _recorded_at(context: LifecycleContext, project: str, network: str, version_id: str) -> str:
    response = get(_client(context), f"{network_url(project, network)}/versions/{version_id}")
    assert response.status_code == 200, response.text
    return str(response.json()["created_at"])


def _network_updated_at(context: LifecycleContext, project: str, name: str | None = None) -> str:
    response = get(_client(context), f"/api/projects/{project}/networks")
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    if name is None:
        (network,) = items
    else:
        (network,) = [item for item in items if item["name"] == name]
    return str(network["updated_at"])


@given("git dates every commit to the same second")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GIT_AUTHOR_DATE", "1767225600 +0000")
    monkeypatch.setenv("GIT_COMMITTER_DATE", "1767225600 +0000")


@when("every network is listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/networks")


@when(parsers.parse('every network is listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/networks?{query}")


@when(parsers.parse('the networks of project "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"/api/projects/{project}/networks"
    )


@then(parsers.parse("the listed network names are {names}"))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    expected = [name.strip().replace('"', "") for name in names.split(",")]
    items = _body(lifecycle_context)["items"]
    assert [item["name"] for item in items] == expected, items


@then(parsers.parse("the network listing reads {pairs}"))
def _(lifecycle_context: LifecycleContext, pairs: str) -> None:
    expected = [pair.strip().replace('"', "") for pair in pairs.split(",")]
    items = _body(lifecycle_context)["items"]
    assert [f"{item['project']}/{item['name']}" for item in items] == expected, items


@then(parsers.parse("the network listing reports {total:d} networks in total"))
def _(lifecycle_context: LifecycleContext, total: int) -> None:
    assert _body(lifecycle_context)["total"] == total, _body(lifecycle_context)


@then(parsers.parse("every listed network counts {count:d} snapshots and holds no time axis"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    items = _body(lifecycle_context)["items"]
    assert all(item["snapshot_count"] == count and "timesteps" not in item for item in items), items


@then(
    parsers.parse(
        'listed network "{project}"/"{network}" was updated when the run\'s output version '
        "was recorded"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    listed = _listed(lifecycle_context, network, project)
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    recorded_at = _recorded_at(lifecycle_context, project, network, run["output_version_id"])
    assert listed["updated_at"] == recorded_at, (listed, run)


@then(parsers.parse('listed network "{project}"/"{network}" was last solved as "{status}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, status: str) -> None:
    listed = _listed(lifecycle_context, network, project)
    assert listed["status"] == status, listed


@then(
    parsers.parse('listed network "{project}"/"{network}" has an unfinished run that is "{status}"')
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, status: str) -> None:
    listed = _listed(lifecycle_context, network, project)
    assert listed["unfinished_run_status"] == status, listed


@then(parsers.parse('listed network "{project}"/"{network}" has no unfinished run'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    listed = _listed(lifecycle_context, network, project)
    assert listed["unfinished_run_status"] is None, listed


@then(parsers.parse('the network was updated when version "{label}" was recorded'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    body = _body(lifecycle_context)
    recorded_at = _recorded_at(
        lifecycle_context, body["project"], body["name"], versions_context.by_label[label]
    )
    assert body["updated_at"] == recorded_at, body


@then(
    parsers.re(
        r'listed project "(?P<project>[^"]+)" counts (?P<count>\d+) networks? '
        r"and was updated when its network was$"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, count: str) -> None:
    listed = _listed(lifecycle_context, project)
    assert listed["network_count"] == int(count), listed
    assert listed["last_updated_at"] == _network_updated_at(lifecycle_context, project), listed


@then(parsers.re(r'listed project "(?P<project>[^"]+)" counts (?P<count>\d+) networks?$'))
def _(lifecycle_context: LifecycleContext, project: str, count: str) -> None:
    listed = _listed(lifecycle_context, project)
    assert listed["network_count"] == int(count), listed


@then(
    parsers.re(
        r'listed project "(?P<project>[^"]+)" counts (?P<count>\d+) networks? '
        r"and was updated when it was$"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, count: str) -> None:
    listed = _listed(lifecycle_context, project)
    assert listed["network_count"] == int(count), listed
    assert listed["last_updated_at"] == listed["updated_at"], listed


@then(
    parsers.re(
        r"the project counts (?P<count>\d+) networks? "
        r'and was updated when its network "(?P<network>[^"]+)" was$'
    )
)
def _(lifecycle_context: LifecycleContext, count: str, network: str) -> None:
    body = _body(lifecycle_context)
    assert body["network_count"] == int(count), body
    updated_at = _network_updated_at(lifecycle_context, body["name"], network)
    assert body["last_updated_at"] == updated_at, body


@then(
    parsers.re(
        r"the project counts (?P<count>\d+) networks? "
        r'and was updated at the later of itself and its network "(?P<network>[^"]+)"$'
    )
)
def _(lifecycle_context: LifecycleContext, count: str, network: str) -> None:
    body = _body(lifecycle_context)
    assert body["network_count"] == int(count), body
    network_updated_at = _network_updated_at(lifecycle_context, body["name"], network)
    later = max(_parse_timestamp(body["updated_at"]), _parse_timestamp(network_updated_at))
    assert _parse_timestamp(body["last_updated_at"]) == later, body


def _parse_timestamp(text: str) -> datetime:
    return datetime.fromisoformat(text)


@when(parsers.parse('the stored file of network "{network}" is unreadable'))
def _(network: str) -> None:
    (stored,) = [
        path
        for path in (Path.home() / "tz-ps-conductor").rglob("*.json")
        if network in path.read_text()
    ]
    stored.write_text('{"network": {}}')
