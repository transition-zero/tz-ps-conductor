from __future__ import annotations

import json
from typing import Any

import duckdb
import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models import ComponentModel, NetworkKey, NetworkModel

from tests.steps.api_client import (
    FRAMEWORK,
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    get,
    network_url,
    patch_bytes,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.network_versions import VersionsContext
from tz_ps_conductor.dependencies import get_warehouse


def _compare_url(project: str, network: str) -> str:
    return f"{network_url(project, network)}/versions:compare"


def _compare(context: LifecycleContext, project: str, network: str, query: str) -> None:
    context.response = get(_client(context), f"{_compare_url(project, network)}?{query}")


def _read_timesteps(context: LifecycleContext, project: str, network: str) -> list[str]:
    timesteps: list[str] = get(_client(context), network_url(project, network)).json()["timesteps"]
    return timesteps


def _send_series(
    context: LifecycleContext, project: str, network: str, body: dict[str, Any]
) -> None:
    response = patch_bytes(
        _client(context),
        f"{network_url(project, network)}/series",
        json.dumps(body).encode("utf-8"),
        JSON_MEDIA_TYPE,
    )
    assert response.status_code == 200, response.json()


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" with generators {names} '
        "over {count:d} timesteps"
    )
)
def _(
    lifecycle_context: LifecycleContext, project: str, network: str, names: str, count: int
) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network, timesteps=tuple(f"t{index}" for index in range(count)))
    generators = tuple(
        {"component_type": "Generator", "name": name.strip().strip('"'), "bus": "zone_1"}
        for name in names.split(",")
    )
    add_components(
        client, ({"component_type": "Bus", "name": "zone_1"}, *generators), project, network
    )


@given(
    parsers.parse(
        'a {attribute} series is written for generators {names} of network "{network}" '
        'of "{project}"'
    )
)
@when(
    parsers.parse(
        'a {attribute} series is written for generators {names} of network "{network}" '
        'of "{project}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, attribute: str, names: str, network: str, project: str
) -> None:
    count = len(_read_timesteps(lifecycle_context, project, network))
    by_name = {name.strip().strip('"'): [0.5] * count for name in names.split(",")}
    _send_series(lifecycle_context, project, network, {"generators": {attribute: by_name}})


@when(
    parsers.parse(
        'the {attribute} series of generator "{name}" is taken out of network "{network}" '
        'of "{project}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, attribute: str, name: str, network: str, project: str
) -> None:
    _send_series(lifecycle_context, project, network, {"generators": {attribute: {name: None}}})


@when(
    parsers.parse(
        'the timesteps of network "{network}" of "{project}" are cut to the first {count:d}'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, count: int) -> None:
    keep = _read_timesteps(lifecycle_context, project, network)[:count]
    response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/timesteps:slice",
        {"keep": keep},
    )
    assert response.status_code == 200, response.json()


def _save_below_http(
    network: str, project: str, types: str, timesteps: tuple[str, ...] = ()
) -> None:
    saved = NetworkModel(name=network, project_name=project, framework_name=FRAMEWORK)
    saved.set_components(
        [
            ComponentModel(component_type=component_type.strip(), name=f"c{index}")
            for index, component_type in enumerate(types.split(","))
        ]
    )
    saved.timesteps = timesteps
    get_warehouse().networks.update(NetworkKey(project=project, name=network), saved, "save")


@when(parsers.parse('network "{network}" of "{project}" is saved with components typed {types}'))
def _(network: str, project: str, types: str) -> None:
    """Below HTTP, because no route stores a type in a spelling the framework does not
    declare, which an imported document can hold."""
    _save_below_http(network, project, types)


@when(
    parsers.parse(
        'network "{network}" of "{project}" is saved over the timesteps {labels} '
        "with components typed {types}"
    )
)
def _(network: str, project: str, types: str, labels: str) -> None:
    """Below HTTP, because no route relabels a timestep in place."""
    _save_below_http(
        network, project, types, tuple(label.strip().strip('"') for label in labels.split(","))
    )


@when("reading a series' values is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> Any:
        raise AssertionError("this read must read no series' values")

    monkeypatch.setattr(duckdb, "connect", _refuse)
    monkeypatch.setattr(StoredSeries, "read", _refuse)
    monkeypatch.setattr(_git, "extract_series", _refuse)


@when(parsers.parse('the version the run authored is remembered as "{label}"'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["output_version_id"], run
    versions_context.by_label[label] = run["output_version_id"]


@when(
    parsers.parse(
        'versions "{from_label}" and "{to_label}" of network "{network}" of "{project}" '
        "are compared"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    from_label: str,
    to_label: str,
    network: str,
    project: str,
) -> None:
    by_label = versions_context.by_label
    _compare(
        lifecycle_context,
        project,
        network,
        f"from={by_label[from_label]}&to={by_label[to_label]}",
    )


@when(
    parsers.parse(
        'version "{label}" of network "{network}" of "{project}" is compared with '
        'version id "{version_id}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    label: str,
    network: str,
    project: str,
    version_id: str,
) -> None:
    _compare(
        lifecycle_context,
        project,
        network,
        f"from={versions_context.by_label[label]}&to={version_id}",
    )


@when(
    parsers.parse(
        'the comparison of network "{network}" of "{project}" is asked for with "{query}"'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str, query: str) -> None:
    _compare(lifecycle_context, project, network, query)


@then(parsers.parse('the comparison runs from version "{from_label}" to version "{to_label}"'))
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    from_label: str,
    to_label: str,
) -> None:
    body = _body(lifecycle_context)
    assert (body["from"]["version_id"], body["to"]["version_id"]) == (
        versions_context.by_label[from_label],
        versions_context.by_label[to_label],
    ), body


@then(parsers.parse("the comparison of the {part} is"))
def _(lifecycle_context: LifecycleContext, part: str, docstring: str) -> None:
    body = _body(lifecycle_context)
    assert body[part] == json.loads(docstring), body[part]


@then(
    parsers.parse(
        "the comparison counts {added:d} added, {removed:d} removed and {changed:d} changed"
    )
)
def _(lifecycle_context: LifecycleContext, added: int, removed: int, changed: int) -> None:
    summary = _body(lifecycle_context)["summary"]
    assert summary == {"added": added, "removed": removed, "changed": changed}, summary


@then("the comparison finds no difference")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["components"] == {}, body
    assert body["series"] == {"added": [], "removed": [], "changed": []}, body
    assert not body["timesteps"]["changed"], body
    assert not body["description"]["changed"], body
    assert body["constraints"] == {"added": [], "removed": [], "changed": []}, body
    assert body["derived_values"] == {"added": [], "removed": [], "changed": []}, body
    assert body["summary"] == {"added": 0, "removed": 0, "changed": 0}, body
