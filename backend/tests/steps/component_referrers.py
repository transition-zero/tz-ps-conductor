"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    FieldReference,
    Framework,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    ValueType,
)

from tests.steps.api_client import (
    components_url,
    create_network,
    create_project,
    network_url,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tests.steps.framework_description import _StubFramework
from tests.steps.network_versions import VersionsContext

_BUS_B_AND_ITS_REFERRERS: tuple[tuple[str, dict[str, Any]], ...] = (
    ("buses", {"component_type": "Bus", "name": "b"}),
    ("buses", {"component_type": "Bus", "name": "x"}),
    ("generators", {"component_type": "Generator", "name": "g", "bus": "b"}),
    ("loads", {"component_type": "Load", "name": "d", "bus": "b"}),
    ("lines", {"component_type": "Line", "name": "ln", "bus0": "x", "bus1": "b"}),
    ("links", {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "b", "bus2": "b"}),
    ("shapes", {"component_type": "Shape", "name": "s", "component": "Bus", "idx": "b"}),
)

# No PyPSA type requires a component that itself requires another, so a chain two
# required references deep needs a framework of its own.
_METER_ON_GENERATOR_ON_BUS: tuple[tuple[str, dict[str, Any]], ...] = (
    ("buses", {"component_type": "Bus", "name": "b"}),
    ("generators", {"component_type": "Generator", "name": "g", "bus": "b"}),
    ("meters", {"component_type": "Meter", "name": "m", "generator": "g"}),
)


class _ChainFramework(_StubFramework):
    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel.model_validate(data)


def _build_required_reference(framework: str, field_name: str, target: str) -> ParameterType:
    return ParameterType(
        name=field_name,
        framework_name=framework,
        value_type=ValueType.STRING,
        display_name=field_name,
        is_output_field=False,
        references=FieldReference(
            kind=ReferenceKind.COMPONENT,
            component_types=(target,),
            strength=ReferenceStrength.REQUIRED,
        ),
    )


def _build_chain_framework(framework: str) -> _ChainFramework:
    return _ChainFramework(
        framework,
        (
            ComponentType(name="Bus", url_token="buses", framework_name=framework),
            ComponentType(
                name="Generator",
                url_token="generators",
                framework_name=framework,
                parameter_types=(_build_required_reference(framework, "bus", "Bus"),),
            ),
            ComponentType(
                name="Meter",
                url_token="meters",
                framework_name=framework,
                parameter_types=(_build_required_reference(framework, "generator", "Generator"),),
            ),
        ),
    )


@dataclass
class ReferrersContext:
    remembered: list[str] = field(default_factory=list)
    network_url: str = ""


@pytest.fixture
def referrers_context() -> ReferrersContext:
    return ReferrersContext()


def _read_referrers(
    context: LifecycleContext, project: str, network: str, params: dict[str, str] | str
) -> None:
    response: Response = _client(context).get(
        f"{network_url(project, network)}/components:referrers", params=params
    )
    context.response = response


def _split_path(path: str) -> dict[str, str]:
    url_token, name = path.split("/", 1)
    return {"type": url_token, "name": name}


def _quoted(listed: str) -> list[str]:
    return re.findall(r'"([^"]+)"', listed)


def _list_removed(context: LifecycleContext) -> list[str]:
    body: Any = _body(context)
    return [f"{removed['type']}/{removed['name']}" for removed in body["removed"]]


@given(parsers.parse('"{project}"/"{network}" holds bus "b" and what refers to it'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    for segment, body in _BUS_B_AND_ITS_REFERRERS:
        response = post(client, components_url(segment, project, network), body)
        assert response.status_code == 201, response.text


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" on a stub framework "{framework}" '
        'where meter "m" requires generator "g", which requires bus "b"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    project: str,
    network: str,
    framework: str,
) -> None:
    stub = _build_chain_framework(framework)
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, framework)
    assert created.status_code == 201, created.text
    for segment, body in _METER_ON_GENERATOR_ON_BUS:
        response = post(client, components_url(segment, project, network), body)
        assert response.status_code == 201, response.text


@when(parsers.parse('the referrers of "{path}" of "{project}"/"{network}" are read'))
def _(lifecycle_context: LifecycleContext, path: str, project: str, network: str) -> None:
    _read_referrers(lifecycle_context, project, network, _split_path(path))


@when(
    parsers.parse(
        'the referrers of "{path}" of "{project}"/"{network}" are read at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    path: str,
    project: str,
    network: str,
    label: str,
) -> None:
    params = {**_split_path(path), "version": versions_context.by_label[label]}
    _read_referrers(lifecycle_context, project, network, params)


@when(parsers.parse('the referrers of "{project}"/"{network}" are read with "{query}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, query: str) -> None:
    _read_referrers(lifecycle_context, project, network, query)


def _read_referrers_in_one_request(
    context: LifecycleContext, url: str, body: dict[str, Any], params: dict[str, str]
) -> None:
    response: Response = _client(context).post(
        f"{url}/components:referrers", json=body, params=params
    )
    context.response = response


@when(parsers.parse('the referrers of {listed} of "{project}"/"{network}" are read in one request'))
def _(
    lifecycle_context: LifecycleContext,
    referrers_context: ReferrersContext,
    listed: str,
    project: str,
    network: str,
) -> None:
    referrers_context.network_url = network_url(project, network)
    body = {"components": [_split_path(path) for path in _quoted(listed)]}
    _read_referrers_in_one_request(lifecycle_context, referrers_context.network_url, body, {})


@when(
    parsers.parse(
        'the referrers of {listed} of "{project}"/"{network}" are read in one request '
        'at version "{label}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    versions_context: VersionsContext,
    listed: str,
    project: str,
    network: str,
    label: str,
) -> None:
    body = {"components": [_split_path(path) for path in _quoted(listed)]}
    params = {"version": versions_context.by_label[label]}
    _read_referrers_in_one_request(lifecycle_context, network_url(project, network), body, params)


@when(
    parsers.parse(
        'the referrers of "{project}"/"{network}" are read in one request with the body {body}'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, body: str) -> None:
    sent = json.loads(body)
    _read_referrers_in_one_request(lifecycle_context, network_url(project, network), sent, {})


@then(parsers.re(r"the read answers for (?P<listed>\"[^\"]+\"(?:, \"[^\"]+\")*) in that order$"))
def _(lifecycle_context: LifecycleContext, listed: str) -> None:
    body: Any = _body(lifecycle_context)
    read = [f"{entry['type']}/{entry['name']}" for entry in body["components"]]
    assert read == _quoted(listed), body


@then("each entry of the read lists what the read of its component alone lists")
def _(lifecycle_context: LifecycleContext, referrers_context: ReferrersContext) -> None:
    body: Any = _body(lifecycle_context)
    for entry in body["components"]:
        params = {"type": entry["type"], "name": entry["name"], "version": body["version_id"]}
        alone = _client(lifecycle_context).get(
            f"{referrers_context.network_url}/components:referrers", params=params
        )
        assert alone.status_code == 200, alone.text
        lists = ("required", "cascade", "advisory")
        assert {key: entry[key] for key in lists} == {key: alone.json()[key] for key in lists}


@then(
    parsers.re(
        r"entry (?P<position>\d+) of the read requires "
        r"(?P<listed>nothing|\"[^\"]+\"(?:, \"[^\"]+\")*)$"
    )
)
def _(lifecycle_context: LifecycleContext, position: str, listed: str) -> None:
    body: Any = _body(lifecycle_context)
    entry = body["components"][int(position) - 1]
    read = [f"{item['type']}/{item['name']}/{item['attribute']}" for item in entry["required"]]
    assert read == _quoted(listed), body


@then(parsers.re(r"the read requires (?P<listed>nothing|\"[^\"]+\"(?:, \"[^\"]+\")*)$"))
def _(lifecycle_context: LifecycleContext, listed: str) -> None:
    body: Any = _body(lifecycle_context)
    read = [f"{entry['type']}/{entry['name']}/{entry['attribute']}" for entry in body["required"]]
    assert read == _quoted(listed), body


@then(parsers.re(r"the read cascades to (?P<listed>nothing|\"[^\"]+\"(?:, \"[^\"]+\")*)$"))
def _(lifecycle_context: LifecycleContext, listed: str) -> None:
    body: Any = _body(lifecycle_context)
    read = [f"{entry['type']}/{entry['name']}" for entry in body["cascade"]]
    assert read == _quoted(listed), body


@then(parsers.re(r"the read advises (?P<listed>nothing|\"[^\"]+\"(?:, \"[^\"]+\")*)$"))
def _(lifecycle_context: LifecycleContext, listed: str) -> None:
    body: Any = _body(lifecycle_context)
    read = [f"{entry['type']}/{entry['name']}/{entry['attribute']}" for entry in body["advisory"]]
    assert read == _quoted(listed), body


@when("the cascade the read lists is remembered")
def _(lifecycle_context: LifecycleContext, referrers_context: ReferrersContext) -> None:
    body: Any = _body(lifecycle_context)
    referrers_context.remembered = [f"{entry['type']}/{entry['name']}" for entry in body["cascade"]]
    assert referrers_context.remembered, "an empty cascade cannot tell a delete apart"


@when("the components the write removed are remembered")
def _(lifecycle_context: LifecycleContext, referrers_context: ReferrersContext) -> None:
    referrers_context.remembered = _list_removed(lifecycle_context)
    assert len(referrers_context.remembered) > 1, "a delete with no cascade proves nothing"


@then(parsers.parse('the write removed "{target}", then the remembered cascade'))
def _(
    lifecycle_context: LifecycleContext, referrers_context: ReferrersContext, target: str
) -> None:
    assert _list_removed(lifecycle_context) == [target, *referrers_context.remembered]


@then("the write removed the remembered components")
def _(lifecycle_context: LifecycleContext, referrers_context: ReferrersContext) -> None:
    assert _list_removed(lifecycle_context) == referrers_context.remembered


@then(parsers.re(r"the write removed (?P<listed>nothing|\"[^\"]+\"(?:, \"[^\"]+\")*)$"))
def _(lifecycle_context: LifecycleContext, listed: str) -> None:
    assert _list_removed(lifecycle_context) == _quoted(listed), _body(lifecycle_context)
