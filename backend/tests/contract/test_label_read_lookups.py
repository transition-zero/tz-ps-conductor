from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
import tz_ps_pypsa
from fastapi.testclient import TestClient
from tz_ps_models import NetworkRecord, NetworkStatus
from tz_ps_runner import Runner, SolveRun

from tests.steps.api_client import PROJECT, get, network_url
from tests.steps.network_dimensions import _build_scenarios
from tests.steps.pypsa_stochastic_solve import _TIMESTEPS, _add_gas_price_system
from tests.support.waits import wait_until
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_NAME = "n"
_URL = network_url(PROJECT, _NAME)


def _build_network(*, has_scenarios: bool) -> Network:
    network = Network(name=_NAME, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = PROJECT
    network.set_timesteps(_TIMESTEPS)
    _add_gas_price_system(network.add_component)
    if has_scenarios:
        network.dimensions = _build_scenarios(low=("Low", 0.4), high=("High", 0.6))
        network.get_component_handle("Generator", "gas").set_member(
            "marginal_cost", 100.0, scenario="high"
        )
    return network


def _save_as_solved(*, has_scenarios: bool) -> None:
    """A version whose status says a solve succeeded, which is all a read of its output
    series asks before it looks at a label."""
    Project.create(PROJECT)
    network = _build_network(has_scenarios=has_scenarios)
    network.model.status = NetworkStatus.SUCCEEDED
    network.save(title="First save")


def _count_calls(monkeypatch: pytest.MonkeyPatch, owner: type, method: str) -> list[int]:
    calls = [0]
    wrapped: Callable[..., Any] = getattr(owner, method)

    def count(*args: Any, **kwargs: Any) -> Any:
        calls[0] += 1
        return wrapped(*args, **kwargs)

    monkeypatch.setattr(owner, method, count)
    return calls


def test_the_results_of_a_run_look_the_run_up_once(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    Project.create(PROJECT)
    run: SolveRun = _build_network(has_scenarios=True).solve()
    wait_until(lambda: run.find_outcome() is not None, "the solve's outcome")
    look_ups = _count_calls(monkeypatch, Runner, "get_authored_version")

    # Act
    response = get(in_process_client, f"/api/runs/{run.run_id}/results?coordinate=scenario=low")

    # Assert
    assert response.status_code == 200, response.text
    assert look_ups == [1]


def test_a_read_of_every_output_series_that_names_no_label_stages_no_series(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _save_as_solved(has_scenarios=True)
    staged = _count_calls(monkeypatch, Project, "_read_series_through_staging")

    # Act
    response = get(in_process_client, f"{_URL}/results/series")

    # Assert
    assert response.status_code == 422, response.text
    assert response.json()["type"] == "/problems/label-required"
    assert staged == [0]


@pytest.mark.parametrize(
    ("query", "record_reads"),
    [
        pytest.param("?attribute=p", 0, id="an attribute is named"),
        pytest.param("", 1, id="no attribute is named"),
    ],
)
def test_an_output_series_read_with_no_dimension_reads_its_record_for_no_attribute_alone(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch, query: str, record_reads: int
) -> None:
    # Arrange
    _save_as_solved(has_scenarios=False)
    reads = _count_calls(monkeypatch, Project, "get_network_record")

    # Act
    response = get(in_process_client, f"{_URL}/results/series{query}")

    # Assert
    assert response.status_code == 200, response.text
    assert reads == [record_reads]


def test_a_component_page_by_label_reads_the_version_whose_labels_it_checked(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    Project.create(PROJECT)
    _build_network(has_scenarios=True).save(title="First save")
    read_record = Project.get_network_record
    checked: list[NetworkRecord] = []

    def read_then_write(holder: Project, name: str, **kwargs: Any) -> NetworkRecord:
        record = read_record(holder, name, **kwargs)
        if not checked:
            checked.append(record)
            later = holder.get_network(name)
            later.get_component_handle("Generator", "gas").set_member(
                "marginal_cost", 500.0, scenario="high"
            )
            later.save(title="A write between the two reads")
        return record

    monkeypatch.setattr(Project, "get_network_record", read_then_write)

    # Act
    response = get(in_process_client, f"{_URL}/components/generators?coordinate=scenario=high")

    # Assert
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["version_id"] == checked[0].version.version_id
    assert [item["marginal_cost"] for item in body["items"]] == [100.0, 0.01]
