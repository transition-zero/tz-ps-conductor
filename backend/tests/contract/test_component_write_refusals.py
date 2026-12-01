"""Which refusal a component write answers when two could apply.

A batch names every operation's type before it applies any edit, and an item write compares
``If-Match`` before any refusal that depends on the network's content. Both orders changed
with the move of the write's work out of the routes, and each is pinned here.
"""

from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.steps.api_client import (
    build_client_on,
    components_url,
    create_network,
    create_project,
    get,
    network_url,
    post,
)
from tz_ps_conductor import Project

_BATCH = f"{network_url()}/components:batch"


def _seed_a_generator_on_a_bus(client: TestClient) -> str:
    create_project(client)
    create_network(client)
    post(client, components_url("carriers"), {"component_type": "Carrier", "name": "AC"})
    post(
        client,
        components_url("buses"),
        {"component_type": "Bus", "name": "zone_1", "carrier": "AC"},
    )
    written = post(
        client,
        components_url("generators"),
        {"component_type": "Generator", "name": "gas", "bus": "zone_1", "p_nom": 100.0},
    )
    return str(written.headers["etag"])


def test_a_batch_names_an_unknown_type_before_it_misses_a_component(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The first operation names a component the network does not hold, and the second a type
    no framework declares. The batch answers the type, because it names every operation's
    type before it applies any edit."""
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
                    {"op": "update", "type": "buses", "name": "nowhere", "body": {"v_nom": 1.0}},
                    {"op": "update", "type": "widgets", "name": "gas", "body": {}},
                ]
            },
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert answer.json()["errors"][0]["location"] == "operations[1].type"


def test_a_delete_answers_a_stale_if_match_before_a_component_it_cannot_find(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A client that read an older version may no longer see the component it asks to delete,
    so the version it expects is answered first."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        stale = _seed_a_generator_on_a_bus(client)
        moved = post(
            client,
            components_url("generators"),
            {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
        )
        assert moved.status_code == 201, moved.text

        # Act
        answer = client.delete(f"{components_url('buses')}/nowhere", headers={"If-Match": stale})

        # Assert
        assert answer.status_code == 412, answer.text


def test_a_batch_sending_an_infinite_number_is_refused(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """JSON carries no infinity, so a client sends it as a string. The refusal is the
    transport's, and a Python caller sets the float itself."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act: the raw token, because a JSON writer refuses to put infinity on the wire.
        answer = client.post(
            _BATCH,
            content=(
                '{"operations": [{"op": "update", "type": "generators", "name": "gas", '
                '"body": {"p_nom_max": Infinity}}]}'
            ),
            headers={"Content-Type": "application/json"},
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert answer.json()["errors"][0]["location"] == "operations[0].p_nom_max"


def test_one_refusal_carries_what_json_cannot_hold_and_what_the_framework_refuses(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A client that sends two bad attributes reads both in one answer, rather than sending
    the request again to find the second."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = client.post(
            _BATCH,
            content=(
                '{"operations": [{"op": "create", "type": "generators", "name": "coal", '
                '"body": {"bus": "zone_1", "p_nom": "abc", "p_nom_max": Infinity}}]}'
            ),
            headers={"Content-Type": "application/json"},
        )

        # Assert
        assert answer.status_code == 422, answer.text
        # In the body's own order, which is where a client reads them.
        assert [error["location"] for error in answer.json()["errors"]] == [
            "operations[0].p_nom",
            "operations[0].p_nom_max",
        ]


def test_a_create_of_a_component_that_exists_says_so_though_json_refused_a_number(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The framework answers first, so a client reads that the component exists."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = client.post(
            components_url("generators"),
            content=(
                '{"component_type": "Generator", "name": "gas", "bus": "zone_1", '
                '"p_nom_max": Infinity}'
            ),
            headers={"Content-Type": "application/json"},
        )

        # Assert
        assert answer.status_code == 409, answer.text
        assert answer.json()["type"] == "/problems/component-exists"


def test_a_batch_answers_its_first_operation_though_a_later_one_sends_infinity(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A number JSON cannot carry is refused where the edit applies, so an earlier edit's
    refusal still comes first."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = client.post(
            _BATCH,
            content=(
                '{"operations": [{"op": "update", "type": "generators", '
                '"name": "nowhere", "body": {"p_nom": 1.0}}, '
                '{"op": "update", "type": "generators", "name": "gas", '
                '"body": {"p_nom_max": Infinity}}]}'
            ),
            headers={"Content-Type": "application/json"},
        )

        # Assert
        assert answer.status_code == 404, answer.text
        assert answer.json()["errors"][0]["location"] == "operations[0].name"


def test_a_refusal_lists_what_the_framework_refuses_then_the_rest_as_they_were_sent(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The create names no bus, so the framework refuses that and never reaches the curve
    holding a boolean. The boolean and the number JSON cannot carry then reach the client in
    the order its own body held them."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        _seed_a_generator_on_a_bus(client)

        # Act
        answer = client.post(
            _BATCH,
            content=(
                '{"operations": [{"op": "create", "type": "generators", "name": "coal", '
                '"body": {"p_nom_max": Infinity, "marginal_cost": {"0": true}}}]}'
            ),
            headers={"Content-Type": "application/json"},
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert [error["location"] for error in answer.json()["errors"]] == [
            "operations[0].bus",
            "operations[0].p_nom_max",
            "operations[0].marginal_cost",
        ]


def test_clearing_a_name_does_not_hide_the_other_attributes_it_cannot_clear(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A component's name cannot be cleared, and neither can its bus. A client reads both
    in one answer."""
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
                        "body": {"name": None, "bus": None},
                    }
                ]
            },
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert {error["location"] for error in answer.json()["errors"]} == {
            "operations[0].name",
            "operations[0].bus",
        }


def test_a_stale_if_match_wins_over_an_item_write_s_own_refusal(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A create whose number cannot be read, sent against a version another writer has
    replaced, answers the stale version rather than the number. That is the order a batch
    publishes for an operation's own refusal, and an item write now answers the same."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        stale = _seed_a_generator_on_a_bus(client)
        moved = post(
            client,
            components_url("generators"),
            {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
        )
        assert moved.status_code == 201, moved.text
        body = {
            "component_type": "Generator",
            "name": "coal",
            "bus": "zone_1",
            "p_nom": "abc",
        }

        # Act
        answer = client.post(components_url("generators"), json=body, headers={"If-Match": stale})
        current = client.post(
            components_url("generators"),
            json=body,
            headers={"If-Match": str(moved.headers["etag"])},
        )

        # Assert
        assert answer.status_code == 412, answer.text
        assert current.status_code == 422, current.text
        assert current.json()["errors"][0]["location"] == "body.p_nom"


def test_a_value_problem_of_the_network_wins_over_a_stale_if_match_on_an_item_write(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """A create whose bus names nothing is a problem of the network, not of the one edit, so
    it is answered whatever version the client holds. ``component_batches.feature`` pins that
    order for a batch, and an item write answers the same."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        stale = _seed_a_generator_on_a_bus(client)
        moved = post(
            client,
            components_url("generators"),
            {"component_type": "Generator", "name": "wind", "bus": "zone_1", "p_nom": 50.0},
        )
        assert moved.status_code == 201, moved.text

        # Act
        answer = client.post(
            components_url("generators"),
            json={"component_type": "Generator", "name": "coal", "bus": "nowhere"},
            headers={"If-Match": stale},
        )

        # Assert
        assert answer.status_code == 422, answer.text
        assert answer.json()["type"] == "/problems/invalid-network-values"


def test_a_delete_refused_by_a_referrer_another_writer_added_answers_the_stale_version(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]]
) -> None:
    """The route compares ``If-Match`` against the version it read, and the conductor then
    reads the components of whatever version is current. A writer that attaches a generator
    to the bus in between makes that refusal belong to a version the client never read, so
    the client is told its own version is stale."""
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        current = _seed_a_generator_on_a_bus(client)
        held = get(client, components_url("buses")).json()["items"]
        assert [component["name"] for component in held] == ["zone_1"]
        attached: list[str] = []
        read = Project.get_network_without_series_values

        def attach_a_generator_first(self: Project, *arguments: object, **named: object) -> Any:
            if not attached:
                attached.append("coal")
                answered = post(
                    client,
                    components_url("generators"),
                    {
                        "component_type": "Generator",
                        "name": "coal",
                        "bus": "zone_1",
                        "p_nom": 10.0,
                    },
                )
                assert answered.status_code == 201, answered.text
            return read(self, *arguments, **named)  # type: ignore[arg-type]

        monkeypatch.setattr(Project, "get_network_without_series_values", attach_a_generator_first)

        # Act
        answer = client.delete(f"{components_url('buses')}/zone_1", headers={"If-Match": current})

        # Assert
        assert answer.status_code == 412, f"{answer.status_code} {answer.text} attached={attached}"
        assert attached == ["coal"]
