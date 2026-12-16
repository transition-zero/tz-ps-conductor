from __future__ import annotations

from typing import Any

import pytest
import tz_ps_pypsa
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import RunRequest, SolveResult
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    RunAttempt,
    StoredVersionInput,
)

from tz_ps_conductor.dependencies import get_persistence, get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_KEY = NetworkKey(project="acme", name="n")
_NETWORK = f"/api/projects/{_KEY.project}/networks/{_KEY.name}"
_TIMESTEPS = ["2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00"]
_PROBLEM = "/problems/network-feature-unknown"

_Call = tuple[str, str, Any]

_BUILDS_THE_NETWORK: list[_Call] = [
    ("PATCH", "", {"description": "2030 pathways"}),
    ("POST", ":copy", {"name": "m"}),
    ("PUT", "/timesteps", {"timesteps": _TIMESTEPS[:2]}),
    ("PUT", "/snapshot-weightings", {"weightings": {"objective": [1.0, 1.0, 1.0]}}),
    ("POST", "/constraints:check", {"constraints": []}),
    ("POST", "/derived-values:check", {"derived_values": []}),
    ("POST", "/expressions:preview", {"mode": "derived", "reference": "generators.p_nom"}),
    ("POST", "/values:query", {"expression": "Generator.p_nom"}),
    ("POST", "/timesteps:slice", {"keep": _TIMESTEPS[:2]}),
    ("GET", "/components:referrers?type=buses&name=a", None),
    ("POST", "/components:batch", {"operations": [], "constraints": []}),
    ("POST", "/components/buses", {"component_type": "Bus", "name": "b"}),
    ("DELETE", "/components/generators/gas", None),
    ("GET", "/methods", None),
    ("POST", "/runs", {}),
]

_BUILDS_THE_RESULTS: list[_Call] = [
    ("GET", "/results", None),
    ("GET", "/results/derived-values", None),
    ("POST", "/results/derived-values:calculate", {"derived_values": []}),
    ("GET", "/components/generators?outputs=true", None),
]

_READS_NO_MODEL: list[tuple[str, str, Any, int]] = [
    ("GET", "", None, 200),
    ("GET", "/versions", None, 200),
    ("GET", "/snapshot-weightings", None, 200),
    ("GET", "/series", None, 200),
    ("GET", "/series:index", None, 200),
    ("GET", "/views", None, 200),
    ("GET", "/components/generators", None, 200),
    ("GET", "/components:columns?type=generators", None, 200),
    ("PUT", "/constraints", {"constraints": []}, 200),
    ("PUT", "/derived-values", {"derived_values": []}, 200),
    ("PATCH", "/series", {"generators": {"p_max_pu": {"gas": [0.1, 0.2, 0.3]}}}, 200),
    ("POST", ":export?format=pypsa-netcdf", None, 202),
    ("DELETE", "", None, 204),
]


def _describe(call: tuple[Any, ...]) -> str:
    return f"{call[0]} {call[1] or '/'}"


@pytest.fixture
def needs_a_feature_the_server_lacks(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> TestClient:
    """The network a newer Conductor saved: its stored list names ``attachments``."""
    project = Project.create(_KEY.project)
    network = Network(name=_KEY.name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _KEY.project
    network.set_timesteps(_TIMESTEPS)
    network.add_component("Bus", "a")
    network.add_component("Generator", "gas", bus="a", p_nom=100.0, marginal_cost=50.0)
    with monkeypatch.context() as newer_build:
        newer_build.setattr(NetworkModel, "requires", property(lambda self: ("attachments",)))
        project.save_network(network, title="Saved by a newer Conductor")
    return in_process_client


def _assert_the_feature_is_named(response: Any) -> None:
    assert response.status_code == 501, response.text
    problem = response.json()
    assert problem["type"] == _PROBLEM
    assert problem["title"] == "Network needs a feature this server lacks"
    assert problem["detail"] == (
        "network 'acme/n' needs the feature 'attachments', which this version of Conductor "
        "does not have. Open it with a newer version."
    )


@pytest.mark.parametrize("call", _BUILDS_THE_NETWORK, ids=_describe)
def test_a_route_that_builds_the_network_answers_501_and_names_the_feature(
    needs_a_feature_the_server_lacks: TestClient, call: _Call
) -> None:
    # Arrange
    method, path, body = call
    before = Project.get(_KEY.project).list_versions(_KEY.name)

    # Act
    response = needs_a_feature_the_server_lacks.request(method, _NETWORK + path, json=body)

    # Assert
    _assert_the_feature_is_named(response)
    assert Project.get(_KEY.project).list_versions(_KEY.name) == before


@pytest.mark.parametrize("call", _BUILDS_THE_RESULTS, ids=_describe)
def test_a_route_that_builds_the_results_answers_501_and_names_the_feature(
    needs_a_feature_the_server_lacks: TestClient, call: _Call
) -> None:
    # Arrange
    method, path, body = call
    parent = Project.get(_KEY.project).list_versions(_KEY.name)[-1].version_id
    # PostgreSQL refuses a version whose run it holds no row for.
    run = get_persistence().run_store.submit(
        RunRequest(
            method="optimize",
            input=StoredVersionInput(
                network=NetworkRef(project=_KEY.project, name=_KEY.name, version_id=parent)
            ),
            target=NewVersionTarget(),
        )
    )
    get_warehouse().networks.update(
        _KEY,
        SolveResult(RunAttempt(run_id=run.run_id, attempt_id=run.job_id)),
        "run output",
        status=NetworkStatus.SUCCEEDED,
        parent_version_id=parent,
    )

    # Act
    response = needs_a_feature_the_server_lacks.request(method, _NETWORK + path, json=body)

    # Assert
    _assert_the_feature_is_named(response)


@pytest.mark.parametrize("call", _READS_NO_MODEL, ids=_describe)
def test_a_route_that_builds_no_network_still_answers(
    needs_a_feature_the_server_lacks: TestClient, call: tuple[str, str, Any, int]
) -> None:
    # Arrange
    method, path, body, status = call

    # Act
    response = needs_a_feature_the_server_lacks.request(method, _NETWORK + path, json=body)

    # Assert
    assert response.status_code == status, response.text


def test_a_write_that_builds_no_network_keeps_the_list_in_the_version_it_adds(
    needs_a_feature_the_server_lacks: TestClient,
) -> None:
    # Act
    written = needs_a_feature_the_server_lacks.put(
        f"{_NETWORK}/constraints", json={"constraints": []}
    )

    # Assert
    assert written.status_code == 200, written.text
    assert get_warehouse().networks.get_document(_KEY).document["requires"] == ["attachments"]
    _assert_the_feature_is_named(needs_a_feature_the_server_lacks.get(f"{_NETWORK}/methods"))


def test_a_network_the_server_can_read_answers_as_before(in_process_client: TestClient) -> None:
    # Arrange
    project = Project.create(_KEY.project)
    network = Network(name=_KEY.name, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _KEY.project
    project.save_network(network, title="Create")

    # Act
    response = in_process_client.get(f"{_NETWORK}/methods")

    # Assert
    assert response.status_code == 200, response.text
