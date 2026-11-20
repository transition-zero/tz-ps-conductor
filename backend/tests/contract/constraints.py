from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import Aliases
from tests.support.http_networks import (
    assert_problem,
    create_network,
    create_project,
    read_current_version,
)

_SNAPSHOTS = build_snapshots(2, 1)
_COMPONENTS: list[dict[str, Any]] = [
    {"component_type": "Bus", "name": "electricity"},
    {"component_type": "Generator", "name": "gas", "bus": "electricity", "p_nom": 100.0},
]
_CAP = {"name": "cap", "expression": "sum(Generator.p_nom) <= 5"}


def _create(client: httpx.Client, aliases: Aliases) -> str:
    project = create_project(client, aliases, "constraints")
    return create_network(client, project, "baseline", _SNAPSHOTS, _COMPONENTS)


def _write(
    client: httpx.Client, path: str, body: dict[str, Any], headers: dict[str, str] | None = None
) -> httpx.Response:
    return client.put(f"{path}/constraints", json=body, headers=headers or {})


def _read(client: httpx.Client, url: str) -> dict[str, Any]:
    response = client.get(url)
    assert response.status_code == httpx.codes.OK, response.text
    body: dict[str, Any] = response.json()
    return body


def test_a_constraints_write_answers_the_new_version_and_an_etag_naming_it(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    before = read_current_version(client, path)

    # Act
    response = _write(client, path, {"constraints": [_CAP]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version_id = response.json()["version_id"]
    assert version_id != before
    assert response.headers["ETag"] == f'"{version_id}"'
    assert read_current_version(client, path) == version_id


def test_a_constraints_write_with_no_title_is_titled_replace_constraints(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)

    # Act
    response = _write(client, path, {"constraints": [_CAP]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    version = _read(client, f"{path}/versions/{response.json()['version_id']}")
    assert version["title"] == "replace constraints"


def test_a_constraints_write_the_network_already_holds_answers_the_version_it_holds(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    held = _write(client, path, {"constraints": [_CAP]}).json()["version_id"]

    # Act
    response = _write(client, path, {"constraints": [{**_CAP, "description": ""}]})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json()["version_id"] == held
    assert response.headers["ETag"] == f'"{held}"'
    assert read_current_version(client, path) == held


def test_a_constraints_write_with_a_stale_if_match_is_412_precondition_failed(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    read = f'"{read_current_version(client, path)}"'
    first = _write(client, path, {"constraints": [_CAP]}, {"If-Match": read})
    assert first.status_code == httpx.codes.OK, first.text

    # Act
    response = _write(
        client,
        path,
        {"constraints": [{"name": "second", "expression": "sum(Generator.p_nom) <= 6"}]},
        {"If-Match": read},
    )

    # Assert
    assert_problem(response, httpx.codes.PRECONDITION_FAILED, "precondition-failed")
    assert [held["name"] for held in _read(client, path)["constraints"]] == ["cap"]


@pytest.mark.parametrize(
    ("expression", "position", "end", "message"),
    [
        ("sum(Generator.p_nom) > 5", 21, 22, "Use `>=`"),
        ("sum(Generator.p_nom) <=", 23, 23, "but found the end"),
        (
            'sum(Generator.p_nom[carrier="wind"]) >= 5',
            19,
            20,
            "Expected `,` or `)`, but found `[`.",
        ),
    ],
    ids=["a strict inequality", "a missing right side", "the old spelling"],
)
def test_a_constraint_the_check_refuses_is_422_invalid_constraints_at_its_expression(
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
    response = _write(client, path, {"constraints": [_CAP, broken]})

    # Assert
    problem = assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-constraints")
    assert "broken" in problem["detail"]
    (error,) = problem["errors"]
    assert error["location"] == "body.constraints.1.expression"
    assert (error["position"], error["end"]) == (position, end)
    assert message in error["message"]
    assert read_current_version(client, path) == before


@pytest.mark.parametrize(
    "body",
    [
        {"constraints": [_CAP, {"name": "cap", "expression": "sum(Load.p_set) >= 1"}]},
        {"constraints": [_CAP, {"name": "Cap", "expression": "sum(Load.p_set) >= 1"}]},
        {"constraints": [{"name": " ", "expression": "sum(Generator.p_nom) <= 5"}]},
        {"constraints": [{"name": "cap"}]},
        {"constraints": [{"name": "cap", "expression": ""}]},
        {"constraints": [{**_CAP, "sense": "<="}]},
        {},
    ],
    ids=[
        "a repeated name",
        "a name repeated in another case",
        "a blank name",
        "no expression",
        "a blank expression",
        "another member",
        "no constraints",
    ],
)
def test_a_body_that_is_not_a_list_of_named_constraints_is_422_validation_failed(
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


def test_a_repeated_constraint_name_is_refused_at_the_list(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    repeated = {"name": "cap", "expression": "sum(Load.p_set) >= 1"}

    # Act
    response = _write(client, path, {"constraints": [_CAP, repeated]})

    # Assert
    problem = assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    (error,) = problem["errors"]
    assert error["location"] == "body.constraints"
    assert "cap" in error["message"]


def test_a_calliope_constraint_the_check_refuses_is_422_invalid_constraints_at_its_expression(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "calliope-constraints")
    components = [
        {"component_type": "Node", "name": "region1"},
        {"component_type": "Tech", "name": "ccgt", "base_tech": "supply"},
        {"component_type": "TechNode", "name": "ccgt@region1", "tech": "ccgt", "node": "region1"},
    ]
    path = create_network(client, project, "baseline", _SNAPSHOTS, components, framework="Calliope")
    before = read_current_version(client, path)
    broken = {"name": "broken", "expression": "sum(TechNode.flow_cap) + sum(Generator.p_nom) <= 5"}

    # Act
    response = _write(client, path, {"constraints": [broken]})

    # Assert
    problem = assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "invalid-constraints")
    (error,) = problem["errors"]
    assert error["location"] == "body.constraints.0.expression"
    assert (error["position"], error["end"]) == (29, 38)
    assert read_current_version(client, path) == before


def test_a_constraints_write_to_a_network_that_does_not_exist_is_404_network_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "constraints")

    # Act
    response = _write(client, f"/projects/{project}/networks/ghost", {"constraints": []})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")


def test_a_network_made_with_its_constraints_is_201_and_holds_them(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "constraints")
    body = {"name": "baseline", "framework": "pypsa", "constraints": [_CAP]}

    # Act
    response = client.post(f"/projects/{project}/networks", json=body)

    # Assert
    assert response.status_code == httpx.codes.CREATED, response.text
    held = _read(client, f"/projects/{project}/networks/baseline")["constraints"]
    assert held == [{**_CAP, "description": ""}]


@pytest.mark.parametrize(
    ("constraints", "slug"),
    [
        ([{"name": "cap", "expression": "sum(Generator.p_nom) > 5"}], "invalid-constraints"),
        ([_CAP, {"name": "CAP", "expression": "sum(Load.p_set) >= 1"}], "validation-failed"),
    ],
    ids=["a strict inequality", "a name repeated in another case"],
)
def test_a_network_made_with_constraints_a_save_refuses_is_422_and_not_made(
    client: httpx.Client, aliases: Aliases, constraints: list[dict[str, str]], slug: str
) -> None:
    # Arrange
    project = create_project(client, aliases, "constraints")
    body = {"name": "baseline", "framework": "pypsa", "constraints": constraints}

    # Act
    response = client.post(f"/projects/{project}/networks", json=body)

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, slug)
    missing = client.get(f"/projects/{project}/networks/baseline")
    assert_problem(missing, httpx.codes.NOT_FOUND, "network-not-found")


def test_the_constraint_vocabulary_must_be_revalidated_and_answers_304_while_current(
    client: httpx.Client,
) -> None:
    # Arrange
    first = client.get("/frameworks/pypsa/constraint-vocabulary")
    assert first.status_code == httpx.codes.OK, first.text

    # Act
    response = client.get(
        "/frameworks/pypsa/constraint-vocabulary",
        headers={"If-None-Match": first.headers["ETag"]},
    )

    # Assert
    assert first.headers["Cache-Control"] == "no-cache"
    assert response.status_code == httpx.codes.NOT_MODIFIED
    assert response.content == b""


def test_the_constraint_vocabulary_of_a_framework_this_deployment_lacks_is_404(
    client: httpx.Client,
) -> None:
    # Act
    response = client.get("/frameworks/genx/constraint-vocabulary")

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "framework-not-found")


def test_a_check_answers_each_constraint_with_its_problems_and_its_counts(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create(client, aliases)
    sent = [
        {"name": "fine", "expression": "sum(Generator.p_nom) <= 5"},
        {"name": "typo", "expression": "sum(Link.p) <= 5"},
    ]

    # Act
    response = client.post(f"{path}/constraints:check", json={"constraints": sent})

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.json() == {
        "constraints": [
            {
                "name": "fine",
                "problems": [],
                "quantities": [
                    {"quantity": "Generator.p_nom", "position": 4, "variables": 0, "constants": 1}
                ],
            },
            {
                "name": "typo",
                "problems": [
                    {
                        "severity": "error",
                        "message": "`Link.p` is a result, which a constraint can't use.",
                        "position": 9,
                        "end": 10,
                    }
                ],
                "quantities": [],
            },
        ]
    }


def test_a_check_on_a_network_that_does_not_exist_is_404_network_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "constraints")

    # Act
    response = client.post(
        f"/projects/{project}/networks/ghost/constraints:check", json={"constraints": []}
    )

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
