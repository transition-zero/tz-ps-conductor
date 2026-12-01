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
    get,
    network_url,
    post,
    put,
)
from tz_ps_conductor import Project
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues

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


def test_an_update_sending_a_null_name_is_refused_and_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A component's name cannot be cleared, so the attribute it was sent with is not saved
    either."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = post(
            client,
            _BATCH,
            {
                "operations": [
                    {
                        "op": "update",
                        "type": "generators",
                        "name": "gas",
                        "body": {"name": None, "p_nom": 140.0},
                    }
                ]
            },
        )

        # Assert
        assert answer.status_code == 422, answer.text
        listed = get(client, components_url("generators")).json()["items"]
        assert [component["p_nom"] for component in listed] == [100.0]


def test_a_create_sending_a_null_name_is_refused(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A create takes its name from the operation, and a null name names nothing."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = post(
            client,
            _BATCH,
            {
                "operations": [
                    {
                        "op": "create",
                        "type": "generators",
                        "name": "coal",
                        "body": {"name": None, "bus": "zone_1", "p_nom": 10.0},
                    }
                ]
            },
        )

        # Assert
        assert answer.status_code == 422, answer.text
        listed = get(client, components_url("generators")).json()["items"]
        assert [component["name"] for component in listed] == ["gas"]


def test_a_constraint_stored_between_the_decision_and_the_read_does_not_refuse_the_write(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The decision to read only the named components, and that read, name one version. A
    constraint stored in between reaches a later version, and reading it here would refuse
    the write for a bus that version holds. The change still lands on the constraint's
    version, so the constraint is not lost."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)
        held = Project.get_components_to_edit
        stored: list[str] = []

        def store_a_constraint_first(
            self: Project, *arguments: object, **named: object
        ) -> NetworkWithoutSeriesValues:
            if not stored:
                stored.append("v2")
                answered = put(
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
                assert answered.status_code == 200, answered.text
            return held(self, *arguments, **named)  # type: ignore[arg-type]

        monkeypatch.setattr(Project, "get_components_to_edit", store_a_constraint_first)

        # Act
        answer = _update_one_generator(client, 140.0)

        # Assert
        assert stored == ["v2"]
        assert answer.status_code == 200, answer.text
        listed = get(client, components_url("generators")).json()["items"]
        assert [component["p_nom"] for component in listed] == [140.0]
        kept = get(client, network_url()).json()["constraints"]
        assert [constraint["name"] for constraint in kept] == ["ac_capacity"]
