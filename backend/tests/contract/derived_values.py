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
_COMPONENTS: list[dict[str, Any]] = [
    {"component_type": "Bus", "name": "electricity"},
    {"component_type": "Generator", "name": "gas", "bus": "electricity", "p_nom": 100.0},
]
_OUT = {"name": "out", "expression": "sum(Generator.p)"}
_GAS_FLOOR = {"name": "gas_floor", "expression": "Generator.p_nom >= 40"}


def _create(client: httpx.Client, aliases: Aliases) -> str:
    project = create_project(client, aliases, "derived")
    return create_network(client, project, "baseline", _SNAPSHOTS, _COMPONENTS)


def _write(
    client: httpx.Client, path: str, body: dict[str, Any], headers: dict[str, str] | None = None
) -> httpx.Response:
    return client.put(f"{path}/derived-values", json=body, headers=headers or {})


def _check(client: httpx.Client, path: str, derived_values: list[Any]) -> httpx.Response:
    return client.post(f"{path}/derived-values:check", json={"derived_values": derived_values})


def _read(client: httpx.Client, url: str) -> dict[str, Any]:
    response = client.get(url)
    assert response.status_code == httpx.codes.OK, response.text
    body: dict[str, Any] = response.json()
    return body


def test_a_derived_values_write_answers_the_new_version_and_an_etag_naming_it(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    before = read_current_version(client, path)

    # Act
    response = _write(client, path, {"derived_values": [_OUT]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version_id = response.json()["version_id"]
    assert version_id != before
    assert response.headers["ETag"] == f'"{version_id}"'
    assert read_current_version(client, path) == version_id


def test_a_derived_values_write_with_no_title_is_titled_replace_derived_values(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)

    # Act
    response = _write(client, path, {"derived_values": [_OUT]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = _read(client, f"{path}/versions/{response.json()['version_id']}")
    assert version["title"] == "replace derived values"


def test_a_derived_values_write_the_network_already_holds_answers_the_version_it_holds(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    held = _write(client, path, {"derived_values": [_OUT]}).json()["version_id"]

    # Act
    response = _write(client, path, {"derived_values": [{**_OUT, "unit": "", "description": ""}]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == held
    assert read_current_version(client, path) == held


def test_a_derived_values_write_with_a_stale_if_match_is_412_precondition_failed(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    read = f'"{read_current_version(client, path)}"'
    first = _write(client, path, {"derived_values": [_OUT]}, {"If-Match": read})
    assert first.status_code == httpx.codes.OK, first.text

    # Act
    response = _write(
        client,
        path,
        {"derived_values": [{"name": "second", "expression": "sum(Generator.p)"}]},
        {"If-Match": read},
    )

    # Assert
    assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert [held["name"] for held in _read(client, path)["derived_values"]] == ["out"]


@pytest.mark.parametrize(
    ("expression", "position", "end", "message"),
    [
        ("sum(Generator.p) <= 5", 17, 19, "found `<=`"),
        ("Generator.p_nim", 10, 15, "Generator.p_nim"),
        ("supply(Generator.p)", 0, 19, "`supply` takes components"),
        ("sum(Generator.p > 1)", 4, 19, "A condition can be used only inside"),
        ("where(Generator.p > 1)", 0, 22, "`where` takes a condition"),
    ],
)
def test_a_derived_value_the_check_refuses_is_422_invalid_derived_values_at_its_expression(
    client: httpx.Client,
    aliases: Aliases,
    expression: str,
    position: int,
    end: int,
    message: str,
) -> None:
    # Arrange
    path = _create(client, aliases)
    before = read_current_version(client, path)
    broken = {"name": "broken", "expression": expression}

    # Act
    response = _write(client, path, {"derived_values": [_OUT, broken]})

    # Assert
    problem = assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-derived-values")
    assert "broken" in problem["detail"]
    (error,) = problem["errors"]
    assert error["location"] == "body.derived_values.1.expression"
    assert (error["position"], error["end"]) == (position, end)
    assert message in error["message"]
    assert read_current_version(client, path) == before


@pytest.mark.parametrize(
    "body",
    [
        {"derived_values": [_OUT, {"name": "out", "expression": "capex()"}]},
        {"derived_values": [_OUT, {"name": "OUT", "expression": "capex()"}]},
        {"derived_values": [{"name": " ", "expression": "sum(Generator.p)"}]},
        {"derived_values": [{"name": "out", "expression": ""}]},
        {"derived_values": [{**_OUT, "kind": "number"}]},
        {},
    ],
    ids=[
        "a repeated name",
        "a name repeated in another case",
        "a blank name",
        "a blank expression",
        "another member",
        "no derived values",
    ],
)
def test_a_body_that_is_not_a_list_of_named_derived_values_is_422_validation_failed(
    client: httpx.Client, aliases: Aliases, body: dict[str, Any]
) -> None:
    # Arrange
    path = _create(client, aliases)
    before = read_current_version(client, path)

    # Act
    response = _write(client, path, body)

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    assert read_current_version(client, path) == before


def test_a_repeated_derived_value_name_is_refused_at_the_list(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    repeated = {"name": "Out", "expression": "capex()"}

    # Act
    response = _write(client, path, {"derived_values": [_OUT, repeated]})

    # Assert
    problem = assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    (error,) = problem["errors"]
    assert error["location"] == "body.derived_values"
    assert "out" in error["message"]


def test_a_derived_values_write_to_a_network_that_does_not_exist_is_404_network_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "derived")

    # Act
    response = _write(client, f"/projects/{project}/networks/ghost", {"derived_values": []})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_a_change_of_the_derived_values_keeps_the_status_objective_and_outputs_of_the_results(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "derived")
    path = create_network(
        client,
        project,
        "baseline",
        _SNAPSHOTS,
        build_template_components("single-snapshot dispatch"),
    )
    write_series(client, path, "loads/p_set/demand", [30.0, 20.0])
    solve(client, path)
    solved = _read(client, f"{path}/results")

    # Act
    response = _write(client, path, {"derived_values": [_OUT]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    network = _read(client, path)
    assert network["status"] == "succeeded"
    assert network["metadata"]["objective"] == pytest.approx(solved["objective"])
    results = _read(client, f"{path}/results")
    assert results["version_id"] == response.json()["version_id"]
    assert results["objective"] == pytest.approx(solved["objective"])
    assert results["outputs"] == solved["outputs"]


def test_a_change_of_the_derived_values_keeps_the_constraint_values_of_the_results(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "derived")
    path = create_network(
        client,
        project,
        "baseline",
        build_snapshots(1, 1),
        build_template_components("single-snapshot expansion"),
    )
    constrained = client.put(f"{path}/constraints", json={"constraints": [_GAS_FLOOR]})
    assert constrained.status_code == httpx.codes.OK, constrained.text
    solve(client, path)
    solved = _read(client, f"{path}/results")["constraints"]

    # Act
    response = _write(client, path, {"derived_values": [_OUT]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert solved, "the results hold no constraint, so this test proves nothing"
    assert _read(client, f"{path}/results")["constraints"] == solved


def test_a_check_answers_each_derived_value_with_its_problems_and_their_positions(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    sent = [
        {"name": "fine", "expression": "sum(supply(Generator))"},
        {"name": "shape", "expression": "supply(Generator.p)"},
    ]

    # Act
    response = _check(client, path, sent)

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json() == {
        "derived_values": [
            {"name": "fine", "problems": []},
            {
                "name": "shape",
                "problems": [
                    {
                        "severity": "error",
                        "message": "`supply` takes components, or nothing for all of them.",
                        "position": 0,
                        "end": 19,
                    }
                ],
            },
        ]
    }


def test_a_check_of_no_derived_values_answers_an_empty_list(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)

    # Act
    response = _check(client, path, [])

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json() == {"derived_values": []}


def test_a_check_of_a_list_holding_a_name_twice_is_422_validation_failed(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)

    # Act
    response = _check(client, path, [_OUT, {"name": "OUT", "expression": "capex()"}])

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def test_a_check_on_a_network_that_does_not_exist_is_404_network_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "derived")

    # Act
    response = _check(client, f"/projects/{project}/networks/ghost", [])

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_a_comparison_answers_each_derived_value_added_removed_and_changed_in_full(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    before = _write(
        client,
        path,
        {
            "derived_values": [
                {"name": "gone", "expression": "sum(Generator.p)"},
                {"name": "kept", "expression": "sum(Generator.p)", "unit": "MWh"},
                {"name": "same", "expression": "capex()"},
            ]
        },
    ).json()["version_id"]
    after = _write(
        client,
        path,
        {
            "derived_values": [
                {"name": "same", "expression": "capex()"},
                {"name": "kept", "expression": "max(Generator.p)", "unit": "MW"},
                {"name": "fresh", "expression": "opex()"},
            ]
        },
    ).json()["version_id"]

    # Act
    compared = _read(client, f"{path}/versions:compare?from={before}&to={after}")

    # Assert
    assert compared["derived_values"] == {
        "added": [{"name": "fresh", "expression": "opex()", "unit": "", "description": ""}],
        "removed": [
            {"name": "gone", "expression": "sum(Generator.p)", "unit": "", "description": ""}
        ],
        "changed": [
            {
                "name": "kept",
                "fields": [
                    {"field": "expression", "from": "sum(Generator.p)", "to": "max(Generator.p)"},
                    {"field": "unit", "from": "MWh", "to": "MW"},
                ],
            }
        ],
    }
