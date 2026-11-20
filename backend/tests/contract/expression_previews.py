from __future__ import annotations

from typing import Any

import httpx

from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    build_template_components,
    create_network,
    create_project,
    read_current_version,
    solve,
)

_SNAPSHOTS = build_snapshots(2, 1)


def _create_solved_two_bus(client: httpx.Client, aliases: Aliases) -> str:
    project = create_project(client, aliases, "previews")
    path = create_network(
        client, project, "baseline", _SNAPSHOTS, build_template_components("two-bus")
    )
    solve(client, path)
    return path


def _preview(client: httpx.Client, path: str, body: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"{path}/expressions:preview", json=body)
    assert response.status_code == httpx.codes.OK, response.text
    preview: dict[str, Any] = response.json()
    return preview


def test_a_preview_names_the_version_and_timesteps_and_spells_each_component(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_solved_two_bus(client, aliases)

    # Act
    body = _preview(client, path, {"mode": "derived", "reference": "Generator.p", "limit": 1})

    # Assert
    assert body == {
        "version_id": read_current_version(client, path),
        "timesteps": _SNAPSHOTS[:1],
        "matched": 3,
        "components": [{"component_type": "Generator", "component": "gas_north"}],
        "value": {
            "dimensions": ["components", "time"],
            "rows": [
                {
                    "component_type": "Generator",
                    "component": "gas_north",
                    "total": 20.0,
                    "values": [20.0],
                }
            ],
        },
        "problem": None,
    }


def test_a_refused_preview_answers_its_problem_in_place_of_a_value(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_solved_two_bus(client, aliases)

    # Act
    body = _preview(client, path, {"mode": "constraint", "reference": "Bus.marginal_price"})

    # Assert
    assert body["value"] is None
    assert body["problem"] == {
        "severity": "error",
        "message": "`Bus.marginal_price` is a result, which a constraint can't use.",
        "position": 4,
        "end": 18,
    }
