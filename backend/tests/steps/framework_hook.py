from __future__ import annotations

from typing import Any

import pytest
from pytest_bdd import given, parsers
from tz_ps_models import ComponentModel, ComponentType, Framework, NetworkModel
from tz_ps_models.errors import Inconsistency

from tests.steps.api_client import create_network, create_project
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.stub_frameworks import DeclaringFramework


class _RuleFramework(DeclaringFramework):
    def __init__(self, name: str, refused: str) -> None:
        super().__init__(name, (ComponentType(name="Bus", url_token="buses", framework_name=name),))
        self.refused = refused

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel.model_validate(data)

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return [
            Inconsistency(component.component_type, component.name, "name", "is refused")
            for component in model.components
            if component.name == self.refused
        ]


@given(
    parsers.parse(
        'project "{project}" holds network "{network}" on a stub framework "{framework}" '
        'whose rule refuses any component named "{refused}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    project: str,
    network: str,
    framework: str,
    refused: str,
) -> None:
    stub = _RuleFramework(framework, refused)
    installed = {item.normalised_name: item for item in Framework.list_frameworks()}
    monkeypatch.setattr(
        "tz_ps_models.framework._frameworks", {**installed, stub.normalised_name: stub}
    )
    client = _client(lifecycle_context)
    create_project(client, project)
    created = create_network(client, project, network, framework)
    assert created.status_code == 201, created.text
