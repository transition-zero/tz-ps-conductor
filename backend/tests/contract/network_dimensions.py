from __future__ import annotations

import json
from collections.abc import Iterator, Mapping, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any

import httpx2
import pytest
import yaml
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator
from tz_ps_models import DimensionLabel, NetworkDimension, NetworkKey
from tz_ps_testing.paths import REPOSITORY

from tests.acceptance.support.alias import Aliases
from tests.steps.api_client import (
    build_client_on,
    network_url,
    poll_until_terminal,
    post,
    store_dispatch_network,
)
from tz_ps_conductor import Project, dependencies, dimension_edits
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.dimension_edits import DimensionEdit, DimensionsEdit, LabelEdit
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.errors import InvalidLabelRemovalError

_CONTRACT = yaml.safe_load(
    (REPOSITORY / "contracts" / "openapi" / "core-api.yaml").read_text(encoding="utf-8")
)
_JSON = "application/json"
_PROBLEM_JSON = "application/problem+json"
_SNAPSHOTS = ["t0", "t1", "t2"]
_LIMIT = 3
_ROOMY_LIMIT = 300

_Label = Mapping[str, str]


def _build_scenarios(*labels: _Label, weights: Sequence[object]) -> dict[str, Any]:
    return {"name": "scenario", "labels": list(labels), "data": {"weight": list(weights)}}


_LOW: _Label = {"key": "low", "name": "Low gas price"}
_HIGH: _Label = {"key": "high", "name": "High gas price"}
_LOW_AND_HIGH = _build_scenarios(_LOW, _HIGH, weights=[0.4, 0.6])


@dataclass(frozen=True)
class _Network:
    client: httpx2.Client
    project: str
    path: str

    @property
    def version_id(self) -> str:
        version: str = self.read().json()["version_id"]
        return version

    def keeps_history(self) -> bool:
        """Whether the server under test keeps each version, as its capabilities say."""
        prefix = self.path.partition("/projects/")[0]
        capabilities = self.client.get(f"{prefix}/capabilities").json()
        kept: bool = capabilities["network_history"]["is_available"]
        return kept

    def read(self, version: str | None = None) -> httpx2.Response:
        return self.client.get(self.path, params={} if version is None else {"version": version})

    def write_dimensions(
        self,
        dimensions: Sequence[Mapping[str, Any]],
        *,
        removed_labels: Mapping[str, Sequence[str]] | None = None,
        if_match: str | None = None,
        title: str | None = None,
    ) -> httpx2.Response:
        """With no ``if_match``, the write names the network's current version."""
        tag = self.version_id if if_match is None else if_match
        return self.client.put(
            f"{self.path}/dimensions",
            json=_build_body(dimensions, removed_labels, title),
            headers={"If-Match": f'"{tag}"'},
        )

    def check_dimensions(
        self,
        dimensions: Sequence[Mapping[str, Any]],
        *,
        removed_labels: Mapping[str, Sequence[str]] | None = None,
    ) -> httpx2.Response:
        return self.client.post(
            f"{self.path}/dimensions:check", json=_build_body(dimensions, removed_labels, None)
        )

    def read_dimensions(self) -> Any:
        return self.read().json().get("dimensions")

    def write_series_member(self, attribute: str, values: Sequence[float]) -> None:
        _expect_ok(
            self.client.patch(
                f"{self.path}/series",
                content=json.dumps({"generators": {attribute: {"gas": list(values)}}}),
                headers={"Content-Type": _JSON},
            )
        )

    def read_series_index(self) -> Any:
        return self.client.get(f"{self.path}/series:index").json()["series"]

    def list_versions(self) -> list[Any]:
        items: list[Any] = self.client.get(f"{self.path}/versions").json()["items"]
        return items


def _build_body(
    dimensions: Sequence[Mapping[str, Any]],
    removed_labels: Mapping[str, Sequence[str]] | None,
    title: str | None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"dimensions": list(dimensions)}
    if removed_labels is not None:
        body["removed_labels"] = dict(removed_labels)
    if title is not None:
        body["title"] = title
    return body


def _create_network(client: httpx2.Client, prefix: str, project: str) -> _Network:
    path = f"{prefix}/projects/{project}/networks/baseline"
    _expect_ok(client.post(f"{prefix}/projects", json={"name": project}))
    _expect_ok(
        client.post(
            f"{prefix}/projects/{project}/networks",
            json={"name": "baseline", "framework": "PyPSA", "timesteps": _SNAPSHOTS},
        )
    )
    operations = [
        {"op": "create", "type": "buses", "name": "a"},
        {
            "op": "create",
            "type": "generators",
            "name": "gas",
            "body": {"bus": "a", "p_nom": 100.0, "marginal_cost": 50.0},
        },
    ]
    _expect_ok(client.post(f"{path}/components:batch", json={"operations": operations}))
    return _Network(client, project, path)


@pytest.fixture
def network(client: httpx2.Client, aliases: Aliases) -> _Network:
    return _create_network(client, "", aliases.alias("dimensions"))


@pytest.fixture
def limited_client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    """The app in this process, so a test can reach the library the routes call, on a
    server that takes ``_LIMIT`` labels in a dimension."""
    storage = {**default_storage, "max_dimension_labels": _LIMIT}
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage)


@pytest.fixture
def roomy_client(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> Iterator[TestClient]:
    storage = {**default_storage, "max_dimension_labels": _ROOMY_LIMIT}
    with ExitStack() as stack:
        yield build_client_on(stack, monkeypatch, storage)


@pytest.fixture
def local_network(limited_client: TestClient) -> _Network:
    return _create_network(limited_client, "/api", "acme")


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


def _set_members_through_the_library(network: _Network) -> None:
    """A constant member of each label and a series member of ``high``. No route writes a
    constant member yet, so the library does."""
    held = Project.get(network.project).get_network("baseline")
    gas = held.get_component_handle("Generator", "gas")
    gas.set_member("marginal_cost", 100.0, scenario="high")
    gas.set_member("marginal_cost", 20.0, scenario="low")
    gas.set_member("p_max_pu", [0.1, 0.2, 0.3], scenario="high")
    held.save(title="set members")


def _read_member_names(network: _Network) -> set[str]:
    held = Project.get(network.project).get_network("baseline")
    gas = held.get_component_handle("Generator", "gas").component
    return {parameter.attribute for parameter in gas.parameters if "[" in parameter.attribute}


def test_declaring_dimensions_answers_200_with_the_version_and_its_etag(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.write_dimensions([_LOW_AND_HIGH])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.headers["content-type"] == _JSON
    body = response.json()
    _validate_against_contract("NetworkVersion", body)
    assert body["version_id"] != before
    assert body["parent_version_id"] in (before, None)
    assert response.headers["etag"] == f'"{body["version_id"]}"'


def test_a_network_reports_the_dimensions_it_was_given(network: _Network) -> None:
    # Arrange
    written = network.write_dimensions([_LOW_AND_HIGH]).json()

    # Act
    response = network.read()

    # Assert
    body = response.json()
    _validate_against_contract("Network", body)
    assert body["version_id"] == written["version_id"]
    assert body["dimensions"] == [_LOW_AND_HIGH]


def test_a_network_that_holds_no_dimension_leaves_them_out_of_its_body(
    network: _Network,
) -> None:
    # Act
    body = network.read().json()

    # Assert
    _validate_against_contract("Network", body)
    assert "dimensions" not in body


def test_a_listed_network_reports_its_dimensions(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))

    # Act
    listed = network.client.get(f"/projects/{network.project}/networks").json()["items"]

    # Assert
    assert [held.get("dimensions") for held in listed] == [[_LOW_AND_HIGH]]


def test_an_earlier_version_reports_the_dimensions_it_held(network: _Network) -> None:
    # Arrange
    earlier = network.write_dimensions([_LOW_AND_HIGH]).json()
    reweighed = _build_scenarios(_LOW, _HIGH, weights=[0.5, 0.5])
    _expect_ok(network.write_dimensions([reweighed]))

    # Act
    response = network.read(version=earlier["version_id"])

    # Assert
    assert network.read_dimensions() == [reweighed]
    if not network.keeps_history():
        _assert_problem(response, httpx2.codes.NOT_FOUND, "version-not-found")
        return
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.json()["dimensions"] == [_LOW_AND_HIGH]


def test_writing_dimensions_saves_the_title_given_or_says_what_was_replaced(
    network: _Network,
) -> None:
    # Act
    titled = network.write_dimensions([_LOW_AND_HIGH], title="Declare two gas prices")
    untitled = network.write_dimensions([_build_scenarios(_LOW, _HIGH, weights=[0.5, 0.5])])

    # Assert
    assert titled.json()["title"] == "Declare two gas prices"
    assert untitled.json()["title"] == "replace dimensions"


def test_new_weights_are_saved_in_a_new_version(network: _Network) -> None:
    # Arrange
    declared = network.write_dimensions([_LOW_AND_HIGH]).json()
    reweighed = _build_scenarios(_LOW, _HIGH, weights=[0.25, 0.75])

    # Act
    response = network.write_dimensions([reweighed])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.json()["version_id"] != declared["version_id"]
    assert network.read_dimensions() == [reweighed]


def test_a_label_sent_with_no_key_takes_a_key_made_from_its_name(network: _Network) -> None:
    # Act
    response = network.write_dimensions(
        [_build_scenarios({"name": "Low gas price"}, {"name": "High (2030)"}, weights=[0.4, 0.6])]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_dimensions()[0]["labels"] == [
        {"key": "low-gas-price", "name": "Low gas price"},
        {"key": "high-2030", "name": "High (2030)"},
    ]


def test_a_new_label_whose_name_gives_a_key_the_dimension_holds_takes_a_number(
    network: _Network,
) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))

    # Act
    response = network.write_dimensions(
        [
            _build_scenarios(
                _LOW, _HIGH, {"name": "HIGH"}, {"name": "high"}, weights=[0.4, 0.6, 0, 0]
            )
        ]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert [label["key"] for label in network.read_dimensions()[0]["labels"]] == [
        "low",
        "high",
        "high-2",
        "high-3",
    ]


def test_a_new_label_never_takes_the_key_of_a_label_the_same_write_removes(
    network: _Network,
) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))

    # Act
    response = network.write_dimensions(
        [_build_scenarios(_LOW, {"name": "High"}, weights=[0.4, 0.6])],
        removed_labels={"scenario": ["high"]},
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_dimensions()[0]["labels"] == [_LOW, {"key": "high-2", "name": "High"}]


def test_a_label_keeps_its_key_when_its_name_changes(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    network.write_series_member("p_max_pu[scenario=high]", [0.1, 0.2, 0.3])
    renamed = _build_scenarios(_LOW, {"key": "high", "name": "Gas crisis"}, weights=[0.4, 0.6])

    # Act
    response = network.write_dimensions([renamed])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_dimensions() == [renamed]
    assert network.read_series_index() == {"generators": {"p_max_pu[scenario=high]": {"gas": 3}}}


def test_a_label_can_be_added(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    medium = {"key": "medium", "name": "Medium gas price"}
    widened = _build_scenarios(_LOW, medium, _HIGH, weights=[0.3, 0.3, 0.4])

    # Act
    response = network.write_dimensions([widened])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_dimensions() == [widened]


def test_a_label_the_request_names_is_removed(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    low_alone = _build_scenarios(_LOW, weights=[1.0])

    # Act
    response = network.write_dimensions([low_alone], removed_labels={"scenario": ["high"]})

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_dimensions() == [low_alone]


def test_every_dimension_is_removed_when_each_label_is_named(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    network.write_series_member("p_max_pu[scenario=high]", [0.1, 0.2, 0.3])

    # Act
    response = network.write_dimensions([], removed_labels={"scenario": ["low", "high"]})

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert "dimensions" not in network.read().json()
    assert network.read_series_index() == {}


def test_removing_a_label_removes_its_series_members_in_the_same_version(
    network: _Network,
) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    network.write_series_member("p_max_pu[scenario=high]", [0.1, 0.2, 0.3])
    network.write_series_member("p_max_pu[scenario=low]", [0.4, 0.5, 0.6])
    network.write_series_member("p_max_pu", [0.7, 0.8, 0.9])
    before = len(network.list_versions())

    # Act
    response = network.write_dimensions(
        [_build_scenarios(_LOW, weights=[1.0])], removed_labels={"scenario": ["high"]}
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert network.read_series_index() == {
        "generators": {"p_max_pu": {"gas": 3}, "p_max_pu[scenario=low]": {"gas": 3}}
    }
    assert len(network.list_versions()) in (before + 1, 1)


def test_removing_a_label_removes_its_constant_and_series_members_and_no_other(
    local_network: _Network,
) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    _set_members_through_the_library(local_network)

    # Act
    response = local_network.write_dimensions(
        [_build_scenarios(_LOW, weights=[1.0])], removed_labels={"scenario": ["high"]}
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert _read_member_names(local_network) == {"marginal_cost[scenario=low]"}
    held = Project.get(local_network.project).get_network("baseline")
    gas = held.get_component_handle("Generator", "gas")
    assert gas.find_value("marginal_cost") == 50.0
    assert gas.find_value("marginal_cost[scenario=low]") == 20.0


def test_a_write_that_leaves_out_a_label_without_naming_it_answers_422_and_writes_nothing(
    network: _Network,
) -> None:
    # Arrange
    declared = network.write_dimensions([_LOW_AND_HIGH]).json()

    # Act
    response = network.write_dimensions([_build_scenarios(_LOW, weights=[1.0])])

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-label-removal")
    assert problem["errors"] == [
        {
            "location": "body.removed_labels",
            "message": (
                "the label 'high' of the dimension 'scenario' is left out, and is not "
                "named as removed"
            ),
        }
    ]
    assert network.version_id == declared["version_id"]
    assert network.read_dimensions() == [_LOW_AND_HIGH]


def test_a_write_that_leaves_out_every_dimension_without_naming_its_labels_answers_422(
    network: _Network,
) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))

    # Act
    response = network.write_dimensions([], removed_labels={"scenario": ["low"]})

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-label-removal")
    assert [error["location"] for error in problem["errors"]] == ["body.removed_labels"]
    assert "'high'" in problem["errors"][0]["message"]
    assert network.read_dimensions() == [_LOW_AND_HIGH]


def test_a_write_that_names_a_label_it_also_sends_answers_422(network: _Network) -> None:
    # Arrange
    _expect_ok(network.write_dimensions([_LOW_AND_HIGH]))
    reweighed = _build_scenarios(_LOW, _HIGH, weights=[0.5, 0.5])

    # Act
    response = network.write_dimensions([reweighed], removed_labels={"scenario": ["high"]})

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-label-removal")
    assert problem["errors"] == [
        {
            "location": "body.removed_labels",
            "message": (
                "the label 'high' of the dimension 'scenario' is named as removed, and is also sent"
            ),
        }
    ]
    assert network.read_dimensions() == [_LOW_AND_HIGH]


def test_a_new_label_that_the_same_write_names_as_removed_is_refused(
    local_network: _Network,
) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_build_scenarios(_LOW, weights=[1.0])]))
    before = local_network.version_id
    edit = DimensionsEdit(
        dimensions=(
            DimensionEdit(
                name="scenario",
                labels=(LabelEdit("Low gas price", "low"), LabelEdit("High gas price", "high")),
                data={"weight": (0.4, 0.6)},
            ),
        ),
        removed_labels=frozenset({("scenario", "high")}),
    )

    # Act
    response = local_network.write_dimensions(
        [_LOW_AND_HIGH], removed_labels={"scenario": ["high"]}
    )
    with pytest.raises(InvalidLabelRemovalError) as refused:
        Project.get(local_network.project).update_dimensions_from_edit(
            "baseline", edit, title="add and remove"
        )

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-label-removal")
    expected = "the label 'high' of the dimension 'scenario' is named as removed, and is also sent"
    assert [error["message"] for error in problem["errors"]] == [expected]
    assert [found.message for found in refused.value.problems] == [expected]
    assert local_network.version_id == before
    assert local_network.read_dimensions() == [_build_scenarios(_LOW, weights=[1.0])]


def test_a_removal_sent_again_answers_the_current_version(network: _Network) -> None:
    # Arrange
    read = network.write_dimensions([_LOW_AND_HIGH]).json()["version_id"]
    low_alone = _build_scenarios(_LOW, weights=[1.0])
    removed = network.write_dimensions(
        [low_alone], removed_labels={"scenario": ["high"]}, if_match=read
    ).json()

    # Act
    response = network.write_dimensions(
        [low_alone], removed_labels={"scenario": ["high"]}, if_match=read
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.json()["version_id"] == removed["version_id"]


def test_writing_the_dimensions_held_answers_the_current_version(network: _Network) -> None:
    # Arrange
    written = network.write_dimensions([_LOW_AND_HIGH]).json()

    # Act
    response = network.write_dimensions([_LOW_AND_HIGH])

    # Assert
    assert response.status_code == httpx2.codes.OK
    assert response.json()["version_id"] == written["version_id"]
    assert response.headers["etag"] == f'"{written["version_id"]}"'


def test_writing_dimensions_with_no_if_match_answers_428_and_writes_nothing(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.client.put(
        f"{network.path}/dimensions", json=_build_body([_LOW_AND_HIGH], None, None)
    )

    # Assert
    problem = _assert_problem(response, httpx2.codes.PRECONDITION_REQUIRED, "precondition-required")
    assert "If-Match" in problem["detail"]
    assert "baseline" in problem["detail"]
    assert network.version_id == before
    assert network.read_dimensions() is None


def test_writing_dimensions_with_a_stale_if_match_answers_412(network: _Network) -> None:
    # Arrange
    stale = network.version_id
    _expect_ok(network.client.patch(network.path, json={"description": "changed"}))

    # Act
    response = network.write_dimensions([_LOW_AND_HIGH], if_match=stale)

    # Assert
    _assert_problem(response, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")
    assert network.read_dimensions() is None


def test_a_stale_if_match_wins_over_a_label_left_out_without_being_named(
    network: _Network,
) -> None:
    # Arrange
    stale = network.write_dimensions([_LOW_AND_HIGH]).json()["version_id"]
    _expect_ok(network.client.patch(network.path, json={"description": "changed"}))

    # Act
    response = network.write_dimensions([_build_scenarios(_LOW, weights=[1.0])], if_match=stale)

    # Assert
    _assert_problem(response, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")


def test_writing_the_dimensions_held_with_a_stale_if_match_answers_the_current_version(
    network: _Network,
) -> None:
    # Arrange
    stale = network.write_dimensions([_LOW_AND_HIGH]).json()["version_id"]
    described = network.client.patch(network.path, json={"description": "changed"})
    _expect_ok(described)

    # Act
    response = network.write_dimensions([_LOW_AND_HIGH], if_match=stale)

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.headers["etag"] == described.headers["etag"]


@pytest.mark.parametrize(
    ("dimension", "location", "message"),
    [
        (
            _build_scenarios(_LOW, _HIGH, weights=[0.4, 0.5]),
            "scenario.data.weight",
            "the weights must sum to 1, and they sum to 0.9",
        ),
        (
            _build_scenarios(_LOW, _HIGH, weights=[1.0]),
            "scenario.data.weight",
            "the dimension has 1 weight for 2 labels",
        ),
        (
            {"name": "scenario", "labels": [_LOW, _HIGH]},
            "scenario.data.weight",
            "stochastic scenarios need a weight for each label",
        ),
        (
            _build_scenarios(_LOW, _HIGH, weights=[1.5, -0.5]),
            "scenario.data.weight[1]",
            "each weight must be 0 or more",
        ),
        (
            _build_scenarios(_LOW, _HIGH, weights=[1.0, "NaN"]),
            "scenario.data.weight[1]",
            "each weight must be a finite number",
        ),
        (
            _build_scenarios(_LOW, {"key": "High Price", "name": "High"}, weights=[0.4, 0.6]),
            "scenario.labels[1].key",
            "the key 'High Price' must hold 1 to 40 of a-z, 0-9, '-' and '_'",
        ),
        (
            _build_scenarios(_LOW, {"key": "low", "name": "Lower"}, weights=[0.4, 0.6]),
            "scenario.labels[1].key",
            "another label of the dimension has the key 'low'",
        ),
        (
            _build_scenarios(_LOW, {"name": "Low gas price"}, weights=[0.4, 0.6]),
            "scenario.labels[1].name",
            "another label of the dimension has the name 'Low gas price'",
        ),
        (
            {"name": "period", "labels": [{"key": "2030", "name": "2030"}], "data": {}},
            "period",
            "a PyPSA network takes no dimension 'period'",
        ),
    ],
    ids=[
        "sum",
        "count",
        "no-weight",
        "negative",
        "nan",
        "bad-key",
        "repeated-key",
        "repeated-name",
        "undeclared-dimension",
    ],
)
def test_dimensions_a_network_cannot_hold_answer_422_located_at_the_fault(
    network: _Network, dimension: Mapping[str, Any], location: str, message: str
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.write_dimensions([dimension])

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "invalid-dimensions")
    assert problem["errors"] == [{"location": location, "message": message}]
    assert network.version_id == before


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"dimensions": [_LOW_AND_HIGH], "labels": []},
        {"dimensions": [{"name": "scenario"}]},
        {"dimensions": [_build_scenarios(_LOW, weights=["one"])]},
        {"dimensions": [_build_scenarios({"key": "low"}, weights=[1.0])]},
        {"dimensions": [_LOW_AND_HIGH], "removed_labels": ["high"]},
        {"dimensions": [_LOW_AND_HIGH], "title": ""},
    ],
    ids=["no-dimensions", "other-field", "no-labels", "not-a-number", "no-name", "list", "title"],
)
def test_a_malformed_body_answers_422_on_the_write_and_on_the_check(
    network: _Network, body: Mapping[str, Any]
) -> None:
    # Act
    written = network.client.put(
        f"{network.path}/dimensions", json=body, headers={"If-Match": f'"{network.version_id}"'}
    )
    checked = network.client.post(f"{network.path}/dimensions:check", json=body)

    # Assert
    _assert_problem(written, httpx2.codes.UNPROCESSABLE_ENTITY, "validation-failed")
    _assert_problem(checked, httpx2.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def test_more_labels_than_the_server_takes_answer_422_and_write_nothing(
    local_network: _Network,
) -> None:
    # Arrange
    labels = [{"name": f"label {index}"} for index in range(_LIMIT + 1)]

    # Act
    response = local_network.write_dimensions(
        [_build_scenarios(*labels, weights=[1.0, *([0.0] * _LIMIT)])]
    )

    # Assert
    problem = _assert_problem(response, httpx2.codes.UNPROCESSABLE_ENTITY, "too-many-labels")
    assert problem["errors"] == [
        {
            "location": "scenario.labels",
            "message": f"the dimension has {_LIMIT + 1} labels, and a save takes {_LIMIT} at most",
        }
    ]
    assert local_network.read_dimensions() is None


def test_as_many_labels_as_the_server_takes_are_saved(local_network: _Network) -> None:
    # Arrange
    labels = [{"name": f"label {index}"} for index in range(_LIMIT)]

    # Act
    response = local_network.write_dimensions(
        [_build_scenarios(*labels, weights=[1.0, *([0.0] * (_LIMIT - 1))])]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert len(local_network.read_dimensions()[0]["labels"]) == _LIMIT


def test_the_capabilities_report_the_most_labels_a_dimension_takes(
    limited_client: TestClient, client: httpx2.Client
) -> None:
    # Act
    limited = limited_client.get("/api/capabilities").json()
    default = client.get("/capabilities").json()

    # Assert
    _validate_against_contract("Capabilities", limited)
    assert limited["network_dimensions"] == {
        "is_available": True,
        "reason": "configured",
        "detail": f"A dimension of a network on this server takes {_LIMIT} labels at most.",
        "max_labels": _LIMIT,
    }
    assert default["network_dimensions"]["max_labels"] == 100


def test_writing_dimensions_of_a_missing_project_or_network_answers_404(
    network: _Network, aliases: Aliases
) -> None:
    # Arrange
    body = _build_body([_LOW_AND_HIGH], None, None)
    headers = {"If-Match": '"1"'}
    absent_project = f"/projects/{aliases.alias('absent')}/networks/baseline"
    absent_network = f"/projects/{network.project}/networks/absent"

    # Act
    no_project = network.client.put(f"{absent_project}/dimensions", json=body, headers=headers)
    no_network = network.client.put(f"{absent_network}/dimensions", json=body, headers=headers)
    unchecked_project = network.client.post(f"{absent_project}/dimensions:check", json=body)
    unchecked_network = network.client.post(f"{absent_network}/dimensions:check", json=body)

    # Assert
    _assert_problem(no_project, httpx2.codes.NOT_FOUND, "project-not-found")
    _assert_problem(no_network, httpx2.codes.NOT_FOUND, "network-not-found")
    _assert_problem(unchecked_project, httpx2.codes.NOT_FOUND, "project-not-found")
    _assert_problem(unchecked_network, httpx2.codes.NOT_FOUND, "network-not-found")


def test_new_dimensions_drop_the_results_of_a_solved_network(limited_client: TestClient) -> None:
    # Arrange
    store_dispatch_network(limited_client)
    run_id: str = post(limited_client, f"{network_url()}/runs", {}).json()["id"]
    assert poll_until_terminal(limited_client, run_id).json()["status"] == "succeeded"
    network = _Network(limited_client, "acme", network_url())
    solved = network.read().json()
    assert solved["status"] == "succeeded"

    # Act
    response = network.write_dimensions([_LOW_AND_HIGH])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    current = network.read().json()
    assert current["status"] == "not_run"
    assert current["results_run_id"] is None
    assert current["dimensions"] == [_LOW_AND_HIGH]
    results = limited_client.get(
        f"{network_url()}/results", params={"version": current["version_id"]}
    )
    _assert_problem(results, httpx2.codes.CONFLICT, "network-not-solved")
    earlier = network.read(version=solved["version_id"])
    if not network.keeps_history():
        _assert_problem(earlier, httpx2.codes.NOT_FOUND, "version-not-found")
        return
    assert earlier.status_code == httpx2.codes.OK, earlier.text
    assert earlier.json()["status"] == "succeeded"
    assert "dimensions" not in earlier.json()


def test_a_write_stores_the_document_the_library_call_stores(local_network: _Network) -> None:
    # Arrange
    project = Project.get(local_network.project)
    _expect_ok(local_network.client.post(f"{local_network.path}:copy", json={"name": "twin"}))
    scenarios = NetworkDimension(
        name="scenario",
        labels=(
            DimensionLabel(key="low", name="Low gas price"),
            DimensionLabel(key="high", name="High gas price"),
        ),
        data={"weight": (0.4, 0.6)},
    )

    # Act
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    project.update_dimensions("twin", [scenarios], title="replace dimensions")

    # Assert
    networks = get_warehouse().networks
    written = networks.get_document(NetworkKey(local_network.project, "baseline")).document
    by_library = networks.get_document(NetworkKey(local_network.project, "twin")).document
    assert written["dimensions"] == by_library["dimensions"]
    assert {**written, "name": "twin"} == by_library


def test_a_check_answers_the_version_it_read_and_no_problem_for_dimensions_a_write_takes(
    network: _Network,
) -> None:
    # Arrange
    before = network.version_id

    # Act
    response = network.check_dimensions([_LOW_AND_HIGH])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.headers["content-type"] == _JSON
    body = response.json()
    _validate_against_contract("DimensionsCheck", body)
    assert body == {"version_id": before, "problems": [], "removed_labels": []}
    assert network.version_id == before
    assert network.read_dimensions() is None


def test_a_check_counts_the_members_each_removal_removes_and_writes_nothing(
    local_network: _Network,
) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    _set_members_through_the_library(local_network)
    before = local_network.version_id

    # Act
    one = local_network.check_dimensions(
        [_build_scenarios(_LOW, weights=[1.0])], removed_labels={"scenario": ["high"]}
    )
    both = local_network.check_dimensions([], removed_labels={"scenario": ["high", "low", "gone"]})

    # Assert
    _validate_against_contract("DimensionsCheck", one.json())
    assert one.json() == {
        "version_id": before,
        "problems": [],
        "removed_labels": [{"dimension": "scenario", "key": "high", "member_count": 2}],
    }
    assert both.json()["problems"] == []
    assert both.json()["removed_labels"] == [
        {"dimension": "scenario", "key": "low", "member_count": 1},
        {"dimension": "scenario", "key": "high", "member_count": 2},
    ]
    assert local_network.version_id == before
    assert _read_member_names(local_network) == {
        "marginal_cost[scenario=high]",
        "marginal_cost[scenario=low]",
        "p_max_pu[scenario=high]",
    }


def test_a_check_lists_each_problem_a_write_would_refuse(local_network: _Network) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    labels = [_LOW, *({"name": f"label {index}"} for index in range(_LIMIT - 1))]

    # Act
    response = local_network.check_dimensions([_build_scenarios(*labels, weights=[0.5, 0.3, 0.3])])

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.json()["problems"] == [
        {
            "location": "body.removed_labels",
            "message": (
                "the label 'high' of the dimension 'scenario' is left out, and is not "
                "named as removed"
            ),
        },
        {
            "location": "scenario.data.weight",
            "message": "the weights must sum to 1, and they sum to 1.1",
        },
    ]
    assert response.json()["removed_labels"] == []


def test_a_check_of_more_labels_than_the_server_takes_lists_the_limit_and_the_removals(
    local_network: _Network,
) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    labels = [_LOW, *({"name": f"label {index}"} for index in range(_LIMIT))]

    # Act
    response = local_network.check_dimensions(
        [_build_scenarios(*labels, weights=[0.5, 0.2, 0.2, 0.2])]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert response.json()["problems"] == [
        {
            "location": "body.removed_labels",
            "message": (
                "the label 'high' of the dimension 'scenario' is left out, and is not "
                "named as removed"
            ),
        },
        {
            "location": "scenario.labels",
            "message": f"the dimension has {_LIMIT + 1} labels, and a save takes {_LIMIT} at most",
        },
    ]


def test_more_labels_than_the_server_takes_are_refused_before_any_key_is_made(
    local_network: _Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def refuse_to_build(*_: object) -> list[str]:
        raise AssertionError("a key was made for a dimension over the limit")

    monkeypatch.setattr(dimension_edits, "build_label_keys", refuse_to_build)
    labels = [{"name": "x" + "." * index} for index in range(_LIMIT + 1)]
    scenarios = _build_scenarios(*labels, weights=[1.0, *([0.0] * _LIMIT)])

    # Act
    written = local_network.write_dimensions([scenarios])
    checked = local_network.check_dimensions([scenarios])

    # Assert
    _assert_problem(written, httpx2.codes.UNPROCESSABLE_ENTITY, "too-many-labels")
    assert [problem["location"] for problem in checked.json()["problems"]] == ["scenario.labels"]


def test_a_stale_if_match_wins_over_more_labels_than_the_server_takes_and_makes_no_key(
    local_network: _Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    def refuse_to_build(*_: object) -> list[str]:
        raise AssertionError("a key was made for a write that names a stale version")

    stale = local_network.version_id
    _expect_ok(local_network.client.patch(local_network.path, json={"description": "changed"}))
    monkeypatch.setattr(dimension_edits, "build_label_keys", refuse_to_build)
    labels = [{"name": "x" + "." * index} for index in range(_LIMIT + 1)]
    few = [{"name": "x"}, {"name": "y"}]

    # Act
    over_limit = local_network.write_dimensions(
        [_build_scenarios(*labels, weights=[1.0, *([0.0] * _LIMIT)])], if_match=stale
    )
    within_limit = local_network.write_dimensions(
        [_build_scenarios(*few, weights=[0.5, 0.5])], if_match=stale
    )

    # Assert
    _assert_problem(over_limit, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")
    _assert_problem(within_limit, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")


def test_a_network_above_a_lowered_limit_answers_412_when_stale_and_422_when_current(
    local_network: _Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    medium = {"key": "medium", "name": "Medium gas price"}
    stale = local_network.write_dimensions(
        [_build_scenarios(_LOW, medium, _HIGH, weights=[0.3, 0.3, 0.4])]
    ).json()["version_id"]
    _expect_ok(local_network.client.patch(local_network.path, json={"description": "changed"}))
    monkeypatch.setattr(dependencies, "_dimension_limits", DimensionLimits(max_labels=1))
    smaller = _build_scenarios(_LOW, _HIGH, weights=[0.4, 0.6])
    removed = {"scenario": ["medium"]}

    # Act
    from_stale = local_network.write_dimensions([smaller], removed_labels=removed, if_match=stale)
    from_current = local_network.write_dimensions([smaller], removed_labels=removed)

    # Assert
    _assert_problem(from_stale, httpx2.codes.PRECONDITION_FAILED, "precondition-failed")
    problem = _assert_problem(from_current, httpx2.codes.UNPROCESSABLE_ENTITY, "too-many-labels")
    assert problem["errors"] == [
        {
            "location": "scenario.labels",
            "message": "the dimension has 2 labels, and a save takes 1 at most",
        }
    ]


class _CountedCoordinates(tuple[tuple[str, str], ...]):
    reads = 0

    def __contains__(self, coordinate: object) -> bool:
        type(self).reads += 1
        return super().__contains__(coordinate)

    def __iter__(self) -> Iterator[tuple[str, str]]:
        type(self).reads += 1
        return super().__iter__()


def test_a_check_reads_each_member_once_however_many_labels_are_removed(
    local_network: _Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _expect_ok(local_network.write_dimensions([_LOW_AND_HIGH]))
    _set_members_through_the_library(local_network)
    list_members = dimension_edits.list_members

    def list_counted_members(*arguments: Any) -> list[Any]:
        return [
            (component, name, _CountedCoordinates(coordinates))
            for component, name, coordinates in list_members(*arguments)
        ]

    monkeypatch.setattr(dimension_edits, "list_members", list_counted_members)
    monkeypatch.setattr(_CountedCoordinates, "reads", 0)

    # Act
    response = local_network.check_dimensions([], removed_labels={"scenario": ["high", "low"]})

    # Assert
    assert [removed["member_count"] for removed in response.json()["removed_labels"]] == [1, 2]
    assert _CountedCoordinates.reads == 3


def test_many_labels_whose_names_give_one_key_take_distinct_keys(roomy_client: TestClient) -> None:
    # Arrange
    network = _create_network(roomy_client, "/api", "acme")
    labels = [{"name": "x" + "." * index} for index in range(_ROOMY_LIMIT)]

    # Act
    response = network.write_dimensions(
        [_build_scenarios(*labels, weights=[1.0, *([0.0] * (_ROOMY_LIMIT - 1))])]
    )

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    assert [label["key"] for label in network.read_dimensions()[0]["labels"]] == [
        "x",
        *(f"x-{number}" for number in range(2, _ROOMY_LIMIT + 1)),
    ]
