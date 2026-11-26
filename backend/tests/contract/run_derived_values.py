from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    assert_problem,
    build_template_components,
    create_network,
    create_project,
    read_current_version,
    solve,
    write_series,
)

_SNAPSHOTS = build_snapshots(2, 1)
_TOTAL = {"name": "total", "expression": "sum(Generator.p)"}
_HOURLY = {"name": "hourly", "expression": "sum(Generator.p, over=components)", "unit": "MW"}


def _create_two_bus(
    client: httpx.Client, aliases: Aliases, extra: list[dict[str, Any]] | None = None
) -> str:
    project = create_project(client, aliases, "derived")
    components = [*build_template_components("two-bus"), *(extra or [])]
    return create_network(client, project, "baseline", _SNAPSHOTS, components)


def _write(client: httpx.Client, path: str, derived_values: list[dict[str, str]]) -> None:
    response = client.put(f"{path}/derived-values", json={"derived_values": derived_values})
    assert response.status_code == httpx.codes.OK, response.text


def _read(client: httpx.Client, url: str) -> dict[str, Any]:
    response = client.get(url)
    assert response.status_code == httpx.codes.OK, response.text
    body: dict[str, Any] = response.json()
    return body


def test_a_runs_derived_values_name_the_version_and_run_and_spell_each_shape(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_two_bus(client, aliases)
    run_id = solve(client, path)
    _write(client, path, [_TOTAL, _HOURLY])

    # Act
    body = _read(client, f"/runs/{run_id}/derived-values")

    # Assert
    assert body["version_id"] == _read(client, f"/runs/{run_id}")["output_version_id"]
    assert body["authoring_run_id"] == run_id
    assert body["timesteps"] == _SNAPSHOTS
    assert (body["measures_computing"], body["measures_unavailable"]) == ([], [])
    assert body["is_live"] is True
    assert body["derived_values"] == [
        {
            **_TOTAL,
            "unit": "",
            "description": "",
            "value": {
                "dimensions": [],
                "rows": [
                    {"component_type": None, "component": None, "total": 80.0, "values": None}
                ],
            },
            "problem": None,
        },
        {
            **_HOURLY,
            "description": "",
            "value": {
                "dimensions": ["time"],
                "rows": [
                    {
                        "component_type": None,
                        "component": None,
                        "total": 80.0,
                        "values": [40.0, 40.0],
                    }
                ],
            },
            "problem": None,
        },
    ]


def test_a_derived_value_with_a_problem_answers_it_in_place_of_a_value(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_two_bus(client, aliases)
    run_id = solve(client, path)
    draft = {"name": "draft", "expression": "sum(Generator.p) <= 5"}

    # Act
    response = client.post(
        f"/runs/{run_id}/derived-values:calculate", json={"derived_values": [draft]}
    )

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    (held,) = response.json()["derived_values"]
    assert held["value"] is None
    assert held["problem"] == {
        "severity": "error",
        "message": "Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`.",
        "position": 17,
        "end": 19,
    }


def test_a_total_that_is_not_a_number_is_spelled_nan(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    swing = {
        "component_type": "Generator",
        "name": "swing",
        "bus": "north",
        "p_nom": 1.0,
        "marginal_cost": 500.0,
        "p_nom_max": "Infinity",
    }
    path = _create_two_bus(client, aliases, [swing])
    write_series(client, path, "generators/p_max_pu/swing", [1.0, 0.0])
    run_id = solve(client, path)
    expression = 'Generator["swing"].p_nom_max * (Generator["swing"].p_max_pu - 0.5)'
    _write(client, path, [{"name": "swing", "expression": expression}])

    # Act
    body = _read(client, f"/runs/{run_id}/derived-values")

    # Assert
    (held,) = body["derived_values"]
    assert [row["total"] for row in held["value"]["rows"]] == ["NaN"]


@pytest.mark.parametrize(
    ("method", "suffix", "body"),
    [
        ("GET", "", None),
        ("POST", ":calculate", {"derived_values": [_TOTAL]}),
    ],
    ids=["the network's own", "drafts"],
)
def test_the_derived_values_of_a_run_that_does_not_exist_are_404_run_not_found(
    client: httpx.Client, method: str, suffix: str, body: dict[str, Any] | None
) -> None:
    # Act
    response = client.request(method, f"/runs/no-such-run/derived-values{suffix}", json=body)

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")


def test_the_results_derived_values_of_a_network_never_solved_are_409_network_not_solved(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_two_bus(client, aliases)

    # Act
    response = client.get(f"{path}/results/derived-values")

    # Assert
    assert_problem(response, httpx.codes.CONFLICT, "network-not-solved")


def test_the_results_derived_values_name_the_version_that_holds_the_results(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_two_bus(client, aliases)
    solve(client, path)
    _write(client, path, [_TOTAL])

    # Act
    body = _read(client, f"{path}/results/derived-values")

    # Assert
    assert body["version_id"] == read_current_version(client, path)
    (held,) = body["derived_values"]
    assert held["value"]["rows"][0]["total"] == pytest.approx(80.0)
