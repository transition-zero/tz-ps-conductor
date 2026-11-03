"""The steps here share ``lifecycle_context`` with api_lifecycle.py and the version labels
of ``versions_context`` with network_versions.py."""

from __future__ import annotations

import json
from typing import Any

from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    FRAMEWORK,
    JSON_MEDIA_TYPE,
    add_dispatch_components,
    create_project,
    get,
    network_url,
    networks_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext

_TIMESTEPS = ("t0", "t1", "t2")
_SERIES = {
    "loads": {"p_set": {"demand": [30.0, 35.0, 40.0]}},
    "generators": {"p_max_pu": {"gas": [1.0, 0.9, 0.8]}},
}


def _copy(context: LifecycleContext, project: str, network: str, body: dict[str, Any]) -> None:
    context.response = post(_client(context), f"{network_url(project, network)}:copy", body)


def _read(context: LifecycleContext, url: str) -> Any:
    response = get(_client(context), url)
    assert response.status_code == 200, response.json()
    return response.json()


def _versioned(url: str, version_id: str | None) -> str:
    return url if version_id is None else f"{url}?version={version_id}"


def _held(context: LifecycleContext, project: str, network: str, version_id: str | None) -> Any:
    url = network_url(project, network)
    record = _read(context, _versioned(url, version_id))
    return {
        "timesteps": record["timesteps"],
        "description": record["description"],
        "components": {
            token: _read(context, _versioned(f"{url}/components/{token}", version_id))["items"]
            for token in sorted(record["component_counts"])
        },
        "series": _read(context, _versioned(f"{url}/series", version_id))["series"],
    }


def _listed(context: LifecycleContext) -> list[Any]:
    items: list[Any] = _body(context)["items"]
    assert items, "the listing is empty, so the check below proves nothing"
    return items


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" with timesteps, the dispatch components'
        " and their series"
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    assert create_project(client, project).status_code == 201
    created = post(
        client,
        networks_url(project),
        {
            "name": network,
            "framework": FRAMEWORK,
            "timesteps": list(_TIMESTEPS),
            "description": "The source's own description",
        },
    )
    assert created.status_code == 201, created.json()
    assert [r.status_code for r in add_dispatch_components(client, project, network)] == [201] * 3
    written = patch_bytes(
        client,
        f"{network_url(project, network)}/series",
        json.dumps(_SERIES).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert written.status_code == 200, written.json()


@when(
    parsers.parse(
        'version {number:d} of network "{network}" of "{project}" is remembered as "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    number: int,
    network: str,
    project: str,
    label: str,
) -> None:
    listing = _read(lifecycle_context, f"{network_url(project, network)}/versions")
    by_number = {item["version_number"]: item["version_id"] for item in listing["items"]}
    versions_context.by_label[label] = by_number[number]


@when(parsers.parse('network "{network}" of "{project}" is copied as "{name}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, name: str) -> None:
    _copy(lifecycle_context, project, network, {"name": name})


@when(
    parsers.parse('network "{network}" of "{project}" is copied as "{name}" into "{destination}"')
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, name: str, destination: str
) -> None:
    _copy(lifecycle_context, project, network, {"name": name, "project": destination})


@when(
    parsers.parse('network "{network}" of "{project}" is copied as "{name}" at version "{label}"')
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    name: str,
    label: str,
) -> None:
    body = {"name": name, "version_id": versions_context.by_label[label]}
    _copy(lifecycle_context, project, network, body)


@when(
    parsers.parse(
        'network "{network}" of "{project}" is copied as "{name}" into "{destination}"'
        ' at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    name: str,
    destination: str,
    label: str,
) -> None:
    body = {
        "name": name,
        "project": destination,
        "version_id": versions_context.by_label[label],
    }
    _copy(lifecycle_context, project, network, body)


@when(parsers.parse('network "{network}" of "{project}" is copied with {body}'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, body: str) -> None:
    _copy(lifecycle_context, project, network, json.loads(body))


@then(parsers.parse('the network body names "{name}" in project "{project}"'))
def _(lifecycle_context: LifecycleContext, name: str, project: str) -> None:
    body = _body(lifecycle_context)
    assert (body["name"], body["project"]) == (name, project), body


@then(
    parsers.parse(
        'network "{copy}" of "{to}" holds what network "{network}" of "{project}" held at'
        ' version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    copy: str,
    to: str,
    network: str,
    project: str,
    label: str,
) -> None:
    source = _held(lifecycle_context, project, network, versions_context.by_label[label])
    assert source["components"], "an empty source would make the check below prove nothing"
    assert _held(lifecycle_context, to, copy, None) == source


@then(parsers.parse('network "{network}" of "{project}" holds no series'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    assert _held(lifecycle_context, project, network, None)["series"] == {}


@then(parsers.parse('network "{network}" of "{project}" is still at version "{label}"'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    network: str,
    project: str,
    label: str,
) -> None:
    current = _read(lifecycle_context, network_url(project, network))["version_id"]
    assert current == versions_context.by_label[label]


@then(
    parsers.parse(
        'the first listed version was copied from version "{label}" of network "{network}"'
        ' of "{project}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
) -> None:
    expected = {
        "project": project,
        "network": network,
        "version_id": versions_context.by_label[label],
    }
    assert _listed(lifecycle_context)[0]["copied_from"] == expected


@then("no listed version after the first was copied from anything")
def _(lifecycle_context: LifecycleContext) -> None:
    later = _listed(lifecycle_context)[1:]
    assert later, "no later version, so the check below proves nothing"
    assert [item["copied_from"] for item in later] == [None] * len(later)


@then("no listed version was copied from anything")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _listed(lifecycle_context)
    assert [item["copied_from"] for item in listed] == [None] * len(listed)


@then(parsers.parse('the first listed version is titled "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    assert _listed(lifecycle_context)[0]["title"] == title


@then(parsers.parse('the first listed version is described as "{description}"'))
def _(lifecycle_context: LifecycleContext, description: str) -> None:
    assert _listed(lifecycle_context)[0]["description"] == description


@then("the first listed version is described by its request note")
def _(lifecycle_context: LifecycleContext) -> None:
    description = _listed(lifecycle_context)[0]["description"]
    assert description.startswith("request urn:uuid:"), description
