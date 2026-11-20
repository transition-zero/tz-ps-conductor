from __future__ import annotations

import pytest
from pytest_bdd import given, parsers, when
from tz_ps_models import ComponentModel, NetworkModel

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.api_client import FRAMEWORK, create_project
from tz_ps_composer.dependencies import get_warehouse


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
