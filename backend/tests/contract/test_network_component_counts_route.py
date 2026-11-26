from __future__ import annotations

from contextlib import ExitStack

from tz_ps_models import ComponentModel, NetworkModel

from tests.support.api_client import (
    NETWORK,
    PROJECT,
    build_client,
    create_project,
    get,
    network_url,
)
from tz_ps_conductor.dependencies import get_warehouse


def test_a_network_on_a_framework_this_deployment_does_not_register_counts_none() -> None:
    with ExitStack() as stack:
        # Arrange
        client = build_client(stack)
        create_project(client)
        stored = NetworkModel(name=NETWORK, project_name=PROJECT, framework_name="nobody")
        # set_components, because adding one refuses a type the framework does not
        # declare, which an imported or older document can still hold.
        stored.set_components(
            [
                ComponentModel(component_type="Bus", name="c0"),
                ComponentModel(component_type="Generator", name="c1"),
            ]
        )
        get_warehouse().networks.add(stored, "create network")

        # Act
        response = get(client, network_url())

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["component_counts"] == {}
