"""What a batch of updates reads, and when it must read the whole network.

A batch of updates to one type reads only the components it names. Each test here names a
version whose own checks read components the batch does not name, so the write must take the
whole network instead.
"""

from __future__ import annotations

from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from tests.steps.api_client import (
    build_client_on,
    components_url,
    create_network,
    create_project,
    network_url,
    post,
    put,
)

_BATCH = f"{network_url()}/components:batch"


def _update_one_generator(client: TestClient, value: float) -> Response:
    body = {
        "operations": [
            {"op": "update", "type": "generators", "name": "gas", "body": {"p_nom": value}}
        ]
    }
    return post(client, _BATCH, body)


def _seed_a_generator_on_a_bus(client: TestClient) -> None:
    create_project(client)
    create_network(client)
    post(client, components_url("carriers"), {"component_type": "Carrier", "name": "AC"})
    post(
        client,
        components_url("buses"),
        {"component_type": "Bus", "name": "zone_1", "carrier": "AC"},
    )
    post(
        client,
        components_url("generators"),
        {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    )


def test_an_update_is_saved_while_a_stored_constraint_steps_through_a_reference(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The constraint reads the bus its generator names, which a read of the generator alone
    does not hold. The write must read the whole network, or the constraint reports a bus
    that the version holds."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)
        stored = put(
            client,
            f"{network_url()}/constraints",
            {
                "constraints": [
                    {
                        "name": "ac_capacity",
                        "expression": 'sum(Generator[bus.carrier="AC"].p_nom) <= 500',
                    }
                ]
            },
        )
        assert stored.status_code == 200, stored.text

        # Act
        answer = _update_one_generator(client, 140.0)

        # Assert
        assert answer.status_code == 200, answer.text


def test_an_update_of_a_type_no_framework_declares_is_located_at_its_operation(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The whole-network path refuses the token at the operation that sent it, and a read of
    the named components must not answer a bare refusal instead."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = post(
            client,
            _BATCH,
            {"operations": [{"op": "update", "type": "widgets", "name": "gas", "body": {}}]},
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert answer.json()["errors"][0]["location"] == "operations[0].type"
