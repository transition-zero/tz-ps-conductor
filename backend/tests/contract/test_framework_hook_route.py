from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from tz_ps_models import ComponentModel, ComponentType, NetworkModel
from tz_ps_models.errors import Inconsistency

from tests.support.api_client import build_client, create_network, create_project, get, network_url
from tests.support.stub_frameworks import DeclaringFramework, install_framework

_FRAMEWORK = "rule-fw"
_REFUSED = "bad"


class _RuleFramework(DeclaringFramework):
    """Its whole-network rule refuses any component named ``_REFUSED``."""

    def __init__(self) -> None:
        super().__init__(
            _FRAMEWORK,
            (ComponentType(name="Bus", url_token="buses", framework_name=_FRAMEWORK),),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel.model_validate(data)

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return [
            Inconsistency(component.component_type, component.name, "name", "is refused")
            for component in model.components
            if component.name == _REFUSED
        ]


def test_a_whole_component_problem_is_located_at_the_batch_operation_that_wrote_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    install_framework(monkeypatch, _RuleFramework())
    operations = [
        {"op": "create", "type": "buses", "name": "good"},
        {"op": "create", "type": "buses", "name": _REFUSED},
    ]

    with ExitStack() as stack:
        client = build_client(stack)
        create_project(client)
        created = create_network(client, framework=_FRAMEWORK)
        assert created.status_code == 201, created.text
        before = get(client, network_url()).json()["version_id"]

        # Act
        response = client.post(f"{network_url()}/components:batch", json={"operations": operations})
        after = get(client, network_url()).json()["version_id"]

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/invalid-network-values"
    assert [error["location"] for error in response.json()["errors"]] == ["operations[1].name"]
    assert after == before
