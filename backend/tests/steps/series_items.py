from __future__ import annotations

import json
from typing import Any

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    ParameterType,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.expressions import AttributeKind

from tests.steps.api_client import (
    JSON_MEDIA_TYPE,
    add_components,
    create_network,
    create_project,
    get,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.framework_description import _StubFramework
from tests.steps.network_versions import VersionsContext
from tests.steps.series_patch import TWO_TIMESTEPS


class _SeriesStubFramework(_StubFramework):
    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)


def _item_url(path: str) -> str:
    return f"/api/projects/acme/networks/baseline/series/{path}"


def _build_headers(media_type: str, if_match: str | None) -> dict[str, str]:
    headers = {"Content-Type": media_type}
    if if_match is not None:
        headers["If-Match"] = f'"{if_match}"'
    return headers


def _send(
    context: LifecycleContext,
    method: str,
    path: str,
    body: bytes | None = None,
    media_type: str = JSON_MEDIA_TYPE,
    if_match: str | None = None,
    query: str | None = None,
) -> None:
    url = _item_url(path) if not query else f"{_item_url(path)}?{query}"
    response: Response = _client(context).request(
        method, url, content=body, headers=_build_headers(media_type, if_match)
    )
    context.response = response


def _find_label(versions: VersionsContext, label: str | None) -> str | None:
    return None if label is None else versions.by_label[label]


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring a "{component_type}" at "{url_token}" '
        'with a series field "{field}"'
    )
)
def _(
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    field: str,
) -> None:
    _install_series_stub(monkeypatch, framework, component_type, url_token, field, ValueType.FLOAT)


@given(
    parsers.parse(
        'a stub framework "{framework}" declaring a "{component_type}" at "{url_token}" '
        'with a text or series field "{field}"'
    )
)
def _(
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    field: str,
) -> None:
    _install_series_stub(monkeypatch, framework, component_type, url_token, field, ValueType.STRING)


def _install_series_stub(
    monkeypatch: pytest.MonkeyPatch,
    framework: str,
    component_type: str,
    url_token: str,
    field: str,
    value_type: ValueType,
) -> None:
    capable = ParameterType(
        name=field,
        framework_name=framework,
        value_type=value_type,
        series_support=SeriesSupport.OPTIONAL,
        display_name=field,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )
    declared = ComponentType(
        name=component_type,
        url_token=url_token,
        framework_name=framework,
        parameter_types=(capable,),
    )
    stub = _SeriesStubFramework(framework, (declared,))
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" on "{framework}" over 2 timesteps '
        'with tech "{component_name}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    project: str,
    network: str,
    framework: str,
    component_name: str,
) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, framework, TWO_TIMESTEPS)
    assert created.status_code == 201, created.json()
    added = post(
        client,
        f"/api/projects/{project}/networks/{network}/components/techs",
        {"component_type": "Tech", "name": component_name},
    )
    assert added.status_code == 201, added.json()


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" over 2 timesteps with buses '
        '"{first}", "{second}" and "{third}" and a link "{link}" with bus2 "{bus2}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    project: str,
    network: str,
    first: str,
    second: str,
    third: str,
    link: str,
    bus2: str,
) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, timesteps=TWO_TIMESTEPS)
    assert created.status_code == 201, created.json()
    bodies = (
        *({"component_type": "Bus", "name": bus} for bus in (first, second, third)),
        {"component_type": "Link", "name": link, "bus0": first, "bus1": second, "bus2": bus2},
    )
    for added in add_components(client, bodies, project, network):
        assert added.status_code == 201, added.json()


@when(
    parsers.re(
        r'the series item "(?P<path>[^"]+)" is put as (?P<values>\[.*\])'
        r'(?: with "(?P<query>[^"]*)")?'
        r'(?: in "(?P<media_type>[^"]+)")?'
        r'(?: if the network is still at version "(?P<label>[^"]+)")?$'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    values: str,
    query: str | None,
    media_type: str | None,
    label: str | None,
) -> None:
    body = json.dumps({"values": json.loads(values)}).encode("utf-8")
    _send(
        lifecycle_context,
        "PUT",
        path,
        body,
        media_type or JSON_MEDIA_TYPE,
        _find_label(versions_context, label),
        query,
    )


@when(parsers.parse('the series item "{path}" is sent the body {body}'))
def _(lifecycle_context: LifecycleContext, path: str, body: str) -> None:
    _send(lifecycle_context, "PUT", path, body.encode("utf-8"))


@when(parsers.parse('the series item "{path}" is read'))
def _(lifecycle_context: LifecycleContext, path: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), _item_url(path))


@when(parsers.parse('the series item "{path}" is read with "{query}"'))
def _(lifecycle_context: LifecycleContext, path: str, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"{_item_url(path)}?{query}")


@when(parsers.parse('the series item "{path}" is read at the remembered version'))
def _(lifecycle_context: LifecycleContext, path: str) -> None:
    assert lifecycle_context.version_id, "no version was remembered"
    url = f"{_item_url(path)}?version={lifecycle_context.version_id}"
    lifecycle_context.response = get(_client(lifecycle_context), url)


@when(parsers.parse('the series item "{path}" is deleted'))
def _(lifecycle_context: LifecycleContext, path: str) -> None:
    _send(lifecycle_context, "DELETE", path)


@when(parsers.re(r'the series item "(?P<path>[^"]+)" is deleted with "(?P<query>[^"]*)"$'))
def _(lifecycle_context: LifecycleContext, path: str, query: str) -> None:
    _send(lifecycle_context, "DELETE", path, query=query)


@when(
    parsers.parse(
        'the series item "{path}" is deleted if the network is still at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    label: str,
) -> None:
    _send(lifecycle_context, "DELETE", path, if_match=versions_context.by_label[label])


@then(parsers.re(r"the item holds (?P<values>\[.*\]) over (?P<timesteps>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, values: str, timesteps: str) -> None:
    body = _body(lifecycle_context)
    assert body["values"] == json.loads(values), body
    assert body["timesteps"] == json.loads(timesteps), body


@then(
    parsers.parse('the network holds exactly one version after "{label}", the one the body reports')
)
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    written = _body(lifecycle_context)["version_id"]
    listed = get(
        _client(lifecycle_context), "/api/projects/acme/networks/baseline/versions"
    ).json()["items"]
    ids = [version["version_id"] for version in listed]
    after = ids[ids.index(versions_context.by_label[label]) + 1 :]
    assert after == [written], ids


@then("the write is reported created")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["created"] is True, _body(lifecycle_context)


@then("the write is reported not created")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["created"] is False, _body(lifecycle_context)


@then(parsers.parse('the network holds no version after "{label}", which the body reports'))
def _(lifecycle_context: LifecycleContext, versions_context: VersionsContext, label: str) -> None:
    listed = get(
        _client(lifecycle_context), "/api/projects/acme/networks/baseline/versions"
    ).json()["items"]
    remembered = versions_context.by_label[label]
    assert listed[-1]["version_id"] == remembered, listed
    assert _body(lifecycle_context)["version_id"] == remembered
