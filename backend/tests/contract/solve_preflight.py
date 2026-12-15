from typing import Any

import httpx2
import yaml
from jsonschema import Draft202012Validator
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.dsl.templates import build_snapshots
from tests.acceptance.support.alias import Aliases

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_PROBLEM_JSON = "application/problem+json"


def _create_network(
    client: httpx2.Client, aliases: Aliases, labels: list[str], objective: list[float]
) -> str:
    project = aliases.alias("preflight")
    path = f"/projects/{project}/networks/baseline"
    _expect_ok(client.post("/projects", json={"name": project}))
    _expect_ok(
        client.post(
            f"/projects/{project}/networks",
            json={"name": "baseline", "framework": "PyPSA", "timesteps": labels},
        )
    )
    _expect_ok(
        client.post(f"{path}/components/buses", json={"component_type": "Bus", "name": "bus"})
    )
    _expect_ok(
        client.post(
            f"{path}/components/loads",
            json={"component_type": "Load", "name": "demand", "bus": "bus", "p_set": 10.0},
        )
    )
    _expect_ok(
        client.put(f"{path}/snapshot-weightings", json={"weightings": {"objective": objective}})
    )
    return path


def _expect_ok(response: httpx2.Response) -> None:
    assert response.is_success, f"{response.request.url} answered {response.text}"


def _assert_refused_weighting(response: httpx2.Response) -> list[dict[str, Any]]:
    assert response.status_code == httpx2.codes.UNPROCESSABLE_ENTITY, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == "/problems/invalid-snapshot-weightings"
    rooted = {"$ref": "#/components/schemas/Error", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(problem)
    errors: list[dict[str, Any]] = problem["errors"]
    return errors


def test_an_objective_weighting_of_0_answers_422_located_at_the_snapshot_and_naming_it(
    client: httpx2.Client, aliases: Aliases
) -> None:
    # Arrange
    labels = build_snapshots(4, 1)
    path = _create_network(client, aliases, labels, [3.0, 0.0, 3.0, 3.0])

    # Act
    response = client.post(f"{path}/runs", json={"solve_params": {}})

    # Assert
    (error,) = _assert_refused_weighting(response)
    assert error["location"] == "objective[1]"
    assert labels[1] in error["message"]


def test_an_objective_weighting_of_0_answers_one_error_for_each_snapshot_up_to_20(
    client: httpx2.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_network(client, aliases, build_snapshots(25, 1), [0.0] * 25)

    # Act
    response = client.post(f"{path}/runs", json={"solve_params": {}})

    # Assert
    errors = _assert_refused_weighting(response)
    assert [error["location"] for error in errors] == [f"objective[{index}]" for index in range(20)]


def test_an_objective_weighting_of_0_at_more_than_20_snapshots_counts_the_rest_in_detail(
    client: httpx2.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_network(client, aliases, build_snapshots(25, 1), [0.0] * 25)

    # Act
    response = client.post(f"{path}/runs", json={"solve_params": {}})

    # Assert
    assert len(_assert_refused_weighting(response)) == 20
    assert response.json()["detail"].endswith("; and 5 more")
