from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import httpx
import pytest

from tests.acceptance.dsl.templates import (
    CALLIOPE_NOTEBOOK,
    CALLIOPE_NOTEBOOK_DEMAND,
    build_snapshots,
)
from tests.acceptance.support.alias import build_aliases
from tests.acceptance.support.server import ConductorServer
from tests.support.http_networks import (
    assert_problem,
    build_template_components,
    create_network,
    create_project,
    solve,
    write_series,
)

_UNITS = [
    ("optimal_capacity", "MW"),
    ("installed_capacity", "MW"),
    ("optimal_energy_capacity", "MWh"),
    ("installed_energy_capacity", "MWh"),
    ("supply", "MWh"),
    ("withdrawal", "MWh"),
    ("capex", "currency"),
    ("opex", "currency"),
    ("start_up_opex", "currency"),
    ("shut_down_opex", "currency"),
    ("revenue", "currency"),
    ("congestion_rent", "currency"),
    ("load_weighted_price", "currency/MWh"),
]
_SNAPSHOTS = build_snapshots(2, 1)


@dataclass(frozen=True)
class _SolvedRun:
    client: httpx.Client
    run_id: str

    def query(self, body: dict[str, Any]) -> httpx.Response:
        return self.client.post(f"/runs/{self.run_id}/measures:query", json=body)


@pytest.fixture(scope="module")
def solved(
    conductor_server: ConductorServer, request: pytest.FixtureRequest
) -> Iterator[_SolvedRun]:
    """The "two-bus" network, solved once for the module, as no test here changes it."""
    with httpx.Client(base_url=f"{conductor_server.url}api") as client:
        project = create_project(client, build_aliases(request.config), "measures")
        path = create_network(
            client, project, "two-bus", _SNAPSHOTS, build_template_components("two-bus")
        )
        yield _SolvedRun(client, solve(client, path))


def _read_measures(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"] == "application/json"
    measures: dict[str, Any] = response.json()
    return measures


def test_a_query_by_component_answers_each_row_with_its_unit_and_dimensions(
    solved: _SolvedRun,
) -> None:
    # Act
    measures = _read_measures(solved.query({"measures": ["supply", "installed_capacity"]}))

    # Assert
    assert measures["run_id"] == solved.run_id
    assert measures["group_by"] == ["component_type", "component"]
    supply, capacity = measures["measures"]
    assert (supply["name"], supply["unit"], supply["dimensions"]) == (
        "supply",
        "MWh",
        ["components", "time"],
    )
    assert (capacity["name"], capacity["unit"], capacity["dimensions"]) == (
        "installed_capacity",
        "MW",
        ["components"],
    )
    rows = {
        (row["group"]["component_type"], row["group"]["component"]): row for row in supply["rows"]
    }
    assert rows["Generator", "gas_north"]["total"] == pytest.approx(40.0)
    assert rows["Generator", "gas_north"]["values"] is None


def test_a_query_naming_no_measure_answers_every_pypsa_measure_in_order_with_its_unit(
    solved: _SolvedRun,
) -> None:
    # Act
    measures = _read_measures(solved.query({}))

    # Assert
    assert [(held["name"], held["unit"]) for held in measures["measures"]] == _UNITS


def test_a_query_over_time_names_the_runs_timesteps_and_a_value_at_each(
    solved: _SolvedRun,
) -> None:
    # Act
    measures = _read_measures(
        solved.query({"measures": ["supply"], "group_by": ["carrier"], "over_time": True})
    )

    # Assert
    assert measures["timesteps"] == _SNAPSHOTS
    rows = {row["group"]["carrier"]: row for row in measures["measures"][0]["rows"]}
    assert rows["wind"]["values"] == pytest.approx([20.0, 20.0])
    assert rows["wind"]["total"] == pytest.approx(40.0)


def test_a_run_that_holds_its_measures_names_none_computing_and_none_unavailable(
    solved: _SolvedRun,
) -> None:
    # Act
    measures = _read_measures(solved.query({}))

    # Assert
    assert (measures["measures_computing"], measures["measures_unavailable"]) == ([], [])


def test_a_measure_no_framework_declares_is_422_validation_failed(solved: _SolvedRun) -> None:
    # Act
    response = solved.query({"measures": ["sunshine"]})

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")


def test_the_measures_of_a_run_that_does_not_exist_are_404_run_not_found(
    solved: _SolvedRun,
) -> None:
    # Act
    response = solved.client.post("/runs/no-such-run/measures:query", json={})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")


_CALLIOPE_UNITS = [
    ("optimal_capacity", "power"),
    ("supply", "energy"),
    ("withdrawal", "energy"),
    ("capex", "cost"),
    ("opex", "cost"),
]


@pytest.mark.calliope
def test_a_query_naming_no_measure_answers_every_calliope_measure_in_order_with_its_unit(
    conductor_server: ConductorServer, request: pytest.FixtureRequest
) -> None:
    # Arrange
    _, demand_name, demand_attribute = CALLIOPE_NOTEBOOK_DEMAND
    components = [
        {"component_type": component_type, "name": name, **attributes}
        for component_type, name, attributes in CALLIOPE_NOTEBOOK
    ]
    with httpx.Client(base_url=f"{conductor_server.url}api") as client:
        project = create_project(client, build_aliases(request.config), "calliope-measures")
        path = create_network(
            client, project, "baseline", _SNAPSHOTS, components, framework="Calliope"
        )
        item = f"tech_nodes/{demand_attribute}/{demand_name}"
        write_series(client, path, item, [1000.0] * len(_SNAPSHOTS))
        run = _SolvedRun(client, solve(client, path, {}))

        # Act
        measures = _read_measures(run.query({}))

    # Assert
    assert [(held["name"], held["unit"]) for held in measures["measures"]] == _CALLIOPE_UNITS
