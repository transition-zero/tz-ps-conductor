from __future__ import annotations

import json
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, NetworkModel

from tests.steps.api_client import FRAMEWORK, create_project
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_conductor.dependencies import get_warehouse


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" stored with components typed {types}'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, types: str) -> None:
    _store_network(lifecycle_context, project, network, FRAMEWORK, types)


@given(
    parsers.parse(
        'project "{project}" holds network "{network}", stored on the unregistered framework '
        '"{framework}" with components typed {types}'
    )
)
def _(
    lifecycle_context: LifecycleContext, project: str, network: str, framework: str, types: str
) -> None:
    _store_network(lifecycle_context, project, network, framework, types)


def _store_network(
    lifecycle_context: LifecycleContext, project: str, network: str, framework: str, types: str
) -> None:
    # set_components, because adding one refuses a type not in its declared spelling,
    # which an imported or older document can still hold.
    create_project(_client(lifecycle_context), project)
    stored = NetworkModel(name=network, project_name=project, framework_name=framework)
    stored.set_components(
        [
            ComponentModel(component_type=component_type.strip(), name=f"c{index}")
            for index, component_type in enumerate(types.split(","))
        ]
    )
    get_warehouse().networks.add(stored, "create network")


@when("building a network model is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> NetworkModel:
        raise AssertionError("a network read must build no model")

    monkeypatch.setattr(NetworkModel, "model_validate", _refuse)


@then(parsers.parse("the network counts its components as {counts}"))
def _(lifecycle_context: LifecycleContext, counts: str) -> None:
    body: Any = _body(lifecycle_context)
    assert body["component_counts"] == json.loads(counts), body


@then(parsers.parse("every listed network counts its components as {counts}"))
def _(lifecycle_context: LifecycleContext, counts: str) -> None:
    items: Any = _body(lifecycle_context)["items"]
    assert items, "the listing names no network"
    assert all(item["component_counts"] == json.loads(counts) for item in items), items
