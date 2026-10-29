from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
import tz_ps_pypsa  # noqa: F401  Registers the framework the network is built on.
from tz_ps_datawarehouse import WarehouseKind

from tests.steps.api_client import build_client_on, get, network_url, post
from tz_ps_composer import Network, Project

_TIMESTEP_COUNT = 600
_REFERRERS_OF_TWO = {
    "components": [{"type": "buses", "name": "zone_1"}, {"type": "generators", "name": "gas"}]
}


@pytest.mark.parametrize(
    ("read", "body"),
    [
        ("components/generators", None),
        ("components/generators/gas", None),
        ("components:referrers?type=buses&name=zone_1", None),
        ("components:referrers", _REFERRERS_OF_TWO),
        ("components", None),
    ],
)
def test_a_component_read_answers_no_series_numbers_on_postgresql(
    read: str,
    body: dict[str, Any] | None,
    postgresql_url: str,
    answered_numbers: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    storage = {"warehouse_kind": WarehouseKind.POSTGRESQL.value, "warehouse_url": postgresql_url}
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage)
        network = Network(name="baseline", framework="pypsa")
        network.timesteps = [f"t{index}" for index in range(_TIMESTEP_COUNT)]
        network.add_component("Bus", "zone_1")
        network.add_component(
            "Generator", "gas", bus="zone_1", p_nom=100.0, p_max_pu=[0.5] * _TIMESTEP_COUNT
        )
        Project.create("acme").save_network(network, title="v1")
        answered_numbers.clear()

        # Act
        url = f"{network_url('acme', 'baseline')}/{read}"
        response = get(client, url) if body is None else post(client, url, body)

    # Assert
    assert response.status_code == 200, response.text
    assert answered_numbers == []
