from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest
import yaml
from jsonschema import Draft202012Validator
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.support.alias import Aliases

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"
_SNAPSHOTS = [f"2030-01-01T{hour:02d}:00:00" for hour in (0, 3, 6, 9)]
_DECLARED = {"objective", "generators", "stores"}
_ALL_ONE = [1.0] * len(_SNAPSHOTS)


@dataclass(frozen=True)
class _Network:
    client: httpx2.Client
    project: str
    path: str

    def write_weightings(
        self,
        weightings: Mapping[str, Sequence[object]],
        if_match: str | None = None,
        title: str | None = None,
    ) -> httpx2.Response:
        headers = {} if if_match is None else {"If-Match": f'"{if_match}"'}
        body = {"weightings": weightings} | ({} if title is None else {"title": title})
        return self.client.put(f"{self.path}/snapshot-weightings", json=body, headers=headers)

    def read_weightings(self, version: str | None = None) -> httpx2.Response:
        params = {} if version is None else {"version": version}
        return self.client.get(f"{self.path}/snapshot-weightings", params=params)

    def add_component(self, url_token: str, body: Mapping[str, object]) -> None:
        _expect_ok(self.client.post(f"{self.path}/components/{url_token}", json=body))


@pytest.fixture
def network(client: httpx2.Client, aliases: Aliases) -> _Network:
    project = aliases.alias("weightings")
    _expect_ok(client.post("/projects", json={"name": project}))
    _expect_ok(
        client.post(
            f"/projects/{project}/networks",
            json={"name": "baseline", "framework": "PyPSA", "timesteps": _SNAPSHOTS},
        )
    )
    return _Network(client, project, f"/projects/{project}/networks/baseline")


def _expect_ok(response: httpx2.Response) -> None:
    assert response.is_success, f"{response.request.url} answered {response.text}"


def _validate_against_contract(schema: str, body: Any) -> None:
    rooted = {"$ref": f"#/components/schemas/{schema}", "components": _CONTRACT["components"]}
    Draft202012Validator(rooted).validate(body)


def _assert_problem(response: httpx2.Response, status: int, slug: str) -> dict[str, Any]:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem: dict[str, Any] = response.json()
    assert problem["type"] == f"/problems/{slug}"
    _validate_against_contract("Error", problem)
    return problem


def test_writing_weightings_answers_200_with_the_version_and_its_etag(network: _Network) -> None:
    # Act
    response = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)})

    # Assert
    assert response.status_code == httpx2.codes.OK
    assert response.headers["content-type"] == _JSON
    body = response.json()
    _validate_against_contract("NetworkVersion", body)
    assert response.headers["etag"] == f'"{body["version_id"]}"'


def test_writing_weightings_saves_the_title_given_or_says_what_was_replaced(
    network: _Network,
) -> None:
    # Act
    titled = network.write_weightings(
        {"objective": [3.0] * len(_SNAPSHOTS)}, title="Set snapshot weightings to 3"
    )
    untitled = network.write_weightings({"objective": [2.0] * len(_SNAPSHOTS)})

    # Assert
    assert titled.status_code == httpx2.codes.OK, titled.text
    assert titled.json()["title"] == "Set snapshot weightings to 3"
    assert untitled.json()["title"] == "replace snapshot weightings"


def test_writing_the_weightings_held_answers_the_current_version(network: _Network) -> None:
    # Arrange
    written = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)}).json()

    # Act
    response = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)})

    # Assert
    assert response.status_code == httpx2.codes.OK
    assert response.json()["version_id"] == written["version_id"]
    assert response.headers["etag"] == f'"{written["version_id"]}"'


def test_writing_weightings_of_a_missing_project_answers_404(
    client: httpx2.Client, aliases: Aliases
) -> None:
    # Act
    response = client.put(
        f"/projects/{aliases.alias('absent')}/networks/baseline/snapshot-weightings",
        json={"weightings": {}},
    )

    # Assert
    _assert_problem(response, httpx2.codes.NOT_FOUND, "project-not-found")


def test_writing_weightings_of_a_missing_network_answers_404(network: _Network) -> None:
    # Act
    response = network.client.put(
        f"/projects/{network.project}/networks/absent/snapshot-weightings",
        json={"weightings": {}},
    )

    # Assert
    _assert_problem(response, httpx2.codes.NOT_FOUND, "network-not-found")


def test_writing_weightings_with_a_stale_if_match_answers_412(network: _Network) -> None:
    # Arrange
    stale = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)}).json()
    _expect_ok(network.write_weightings({"objective": [2.0] * len(_SNAPSHOTS)}))

    # Act
    response = network.write_weightings(
        {"objective": [4.0] * len(_SNAPSHOTS)}, if_match=stale["version_id"]
    )

    # Assert
    _assert_problem(response, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")


def test_writing_the_weightings_held_with_a_stale_if_match_answers_the_current_version(
    network: _Network,
) -> None:
    # Arrange
    stale = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)}).json()
    described = network.client.patch(network.path, json={"description": "changed"})
    _expect_ok(described)

    # Act
    response = network.write_weightings(
        {"objective": [3.0] * len(_SNAPSHOTS)}, if_match=stale["version_id"]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    current = described.headers["etag"]
    assert response.headers["etag"] == current
    assert f'"{response.json()["version_id"]}"' == current


@pytest.mark.parametrize(
    ("weightings", "location", "message"),
    [
        ({"objective": [3, 3, 3]}, "objective", "the weighting has 3 values for 4 snapshots"),
        ({"objective": [3, -1, 3, 3]}, "objective[1]", "each weighting must be 0 or more"),
        ({"objective": [3, "NaN", 3, 3]}, "objective[1]", "each weighting must be a finite number"),
        (
            {"objective": [3, "Infinity", 3, 3]},
            "objective[1]",
            "each weighting must be a finite number",
        ),
        (
            {"hours": [3, 3, 3, 3]},
            "hours",
            "a PyPSA network's weightings are objective, generators and stores",
        ),
    ],
    ids=["count", "negative", "nan", "infinity", "undeclared-name"],
)
def test_a_weighting_a_solve_cannot_use_answers_422_located_at_the_weighting(
    network: _Network, weightings: Mapping[str, Sequence[object]], location: str, message: str
) -> None:
    # Act
    response = network.write_weightings(weightings)

    # Assert
    problem = _assert_problem(
        response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-snapshot-weightings"
    )
    assert problem["errors"] == [{"location": location, "message": message}]


def test_reading_weightings_lists_every_name_the_framework_declares(network: _Network) -> None:
    # Arrange
    written = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)}).json()

    # Act
    response = network.read_weightings()

    # Assert
    assert response.status_code == httpx2.codes.OK
    assert response.headers["content-type"] == _JSON
    body = response.json()
    _validate_against_contract("NetworkSnapshotWeightings", body)
    assert body["version_id"] == written["version_id"]
    assert response.headers["etag"] == f'"{written["version_id"]}"'
    assert body["weightings"] == {
        "objective": [3.0] * len(_SNAPSHOTS),
        "generators": _ALL_ONE,
        "stores": _ALL_ONE,
    }


def test_reading_weightings_at_an_earlier_version_answers_its_weightings_and_etag(
    network: _Network,
) -> None:
    # Arrange
    earlier = network.write_weightings({"objective": [3.0] * len(_SNAPSHOTS)}).json()
    _expect_ok(network.write_weightings({"objective": [2.0] * len(_SNAPSHOTS)}))

    # Act
    response = network.read_weightings(version=earlier["version_id"])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    body = response.json()
    _validate_against_contract("NetworkSnapshotWeightings", body)
    assert body["version_id"] == earlier["version_id"]
    assert response.headers["etag"] == f'"{earlier["version_id"]}"'
    assert body["weightings"]["objective"] == [3.0] * len(_SNAPSHOTS)


def test_reading_weightings_at_an_unknown_version_answers_404(network: _Network) -> None:
    # Act
    response = network.read_weightings(version="absent")

    # Assert
    _assert_problem(response, httpx2.codes.NOT_FOUND, "version-not-found")


def test_reading_weightings_of_a_missing_network_answers_404(network: _Network) -> None:
    # Act
    response = network.client.get(
        f"/projects/{network.project}/networks/absent/snapshot-weightings"
    )

    # Assert
    _assert_problem(response, httpx2.codes.NOT_FOUND, "network-not-found")


def test_a_new_time_axis_without_weightings_weighs_each_snapshot_1(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_weightings({name: [3.0] * len(_SNAPSHOTS) for name in _DECLARED}))
    axis = [f"2031-01-01T{hour:02d}:00:00" for hour in range(6)]

    # Act
    response = network.client.put(f"{network.path}/timesteps", json={"timesteps": axis})

    # Assert
    assert response.status_code == httpx2.codes.OK
    _validate_against_contract("NetworkVersion", response.json())
    assert network.read_weightings().json()["weightings"] == {
        name: [1.0] * len(axis) for name in _DECLARED
    }


def test_a_new_time_axis_with_weightings_keeps_them(network: _Network) -> None:
    # Arrange
    axis = [f"2031-01-01T{hour:02d}:00:00" for hour in (0, 6)]

    # Act
    response = network.client.put(
        f"{network.path}/timesteps",
        json={"timesteps": axis, "snapshot_weightings": {"objective": [6.0, 6.0]}},
    )

    # Assert
    assert response.status_code == httpx2.codes.OK
    _validate_against_contract("NetworkVersion", response.json())
    assert network.read_weightings().json()["weightings"] == {
        "objective": [6.0, 6.0],
        "generators": [1.0, 1.0],
        "stores": [1.0, 1.0],
    }


def test_the_time_axis_held_with_weightings_writes_the_weightings(network: _Network) -> None:
    # Act
    response = network.client.put(
        f"{network.path}/timesteps",
        json={"timesteps": _SNAPSHOTS, "snapshot_weightings": {"objective": [3.0] * 4}},
    )

    # Assert
    assert response.status_code == httpx2.codes.OK
    _validate_against_contract("NetworkVersion", response.json())
    assert network.read_weightings().json()["weightings"]["objective"] == [3.0] * 4


def test_the_time_axis_held_with_weightings_and_a_stale_if_match_answers_412(
    network: _Network,
) -> None:
    # Arrange
    stale = network.write_weightings({"objective": [2.0] * len(_SNAPSHOTS)}).json()
    _expect_ok(network.write_weightings({"objective": [4.0] * len(_SNAPSHOTS)}))

    # Act
    response = network.client.put(
        f"{network.path}/timesteps",
        json={"timesteps": _SNAPSHOTS, "snapshot_weightings": {"objective": [3.0] * 4}},
        headers={"If-Match": f'"{stale["version_id"]}"'},
    )

    # Assert
    _assert_problem(response, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_new_time_axis_with_weightings_it_cannot_use_answers_422(network: _Network) -> None:
    # Act
    response = network.client.put(
        f"{network.path}/timesteps",
        json={"timesteps": ["a", "b"], "snapshot_weightings": {"objective": [6.0]}},
    )

    # Assert
    problem = _assert_problem(
        response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-snapshot-weightings"
    )
    assert problem["errors"] == [
        {"location": "objective", "message": "the weighting has 1 values for 2 snapshots"}
    ]


def test_a_slice_answers_a_warning_for_investment_charged_for_part_of_a_year(
    network: _Network,
) -> None:
    # Arrange
    network.add_component("buses", {"component_type": "Bus", "name": "electricity"})
    network.add_component(
        "generators",
        {
            "component_type": "Generator",
            "name": "gas",
            "bus": "electricity",
            "p_nom_extendable": True,
            "overnight_cost": 800_000.0,
        },
    )

    # Act
    response = network.client.post(f"{network.path}/timesteps:slice", json={"keep": _SNAPSHOTS[:1]})

    # Assert
    assert response.status_code == httpx2.codes.OK
    body = response.json()
    _validate_against_contract("TimestepsSliceWrite", body)
    assert response.headers["etag"] == f'"{body["version_id"]}"'
    assert body["warnings"] == [
        {
            "type": "part-year-investment",
            "location": "snapshot_weightings.objective",
            "message": "investment costs are charged for 1 of the year's 8760 hours",
        }
    ]


def test_a_slice_with_no_investment_answers_no_warning(network: _Network) -> None:
    # Act
    response = network.client.post(f"{network.path}/timesteps:slice", json={"keep": _SNAPSHOTS[:1]})

    # Assert
    assert response.status_code == httpx2.codes.OK
    body = response.json()
    _validate_against_contract("TimestepsSliceWrite", body)
    assert body["warnings"] == []


def test_the_comparison_summarises_each_weighting(network: _Network) -> None:
    # Arrange
    written = network.write_weightings({"objective": [3.0, 3.0, 3.0, 2.0]}).json()

    # Act
    response = network.client.get(
        f"{network.path}/versions:compare",
        params={"from": written["parent_version_id"], "to": written["version_id"]},
    )

    # Assert
    assert response.status_code == httpx2.codes.OK
    compared = response.json()["snapshot_weightings"]
    _validate_against_contract("SnapshotWeightingsComparison", compared)
    unchanged = {"values": [{"value": 1.0, "snapshots": 4}], "other_snapshots": 0}
    assert compared == {
        "changed": True,
        "weightings": [
            {
                "name": "objective",
                "changed": True,
                "from": unchanged,
                "to": {
                    "values": [{"value": 3.0, "snapshots": 3}, {"value": 2.0, "snapshots": 1}],
                    "other_snapshots": 0,
                },
            },
            {"name": "generators", "changed": False, "from": unchanged, "to": unchanged},
            {"name": "stores", "changed": False, "from": unchanged, "to": unchanged},
        ],
    }
