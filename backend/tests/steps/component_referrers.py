"""The steps here share ``lifecycle_context`` with api_lifecycle.py and read the version
ids a scenario names from network_versions.py's ``versions_context``."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import components_url, network_url, post
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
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


@dataclass
class ReferrersContext:
    remembered: list[str] = field(default_factory=list)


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
