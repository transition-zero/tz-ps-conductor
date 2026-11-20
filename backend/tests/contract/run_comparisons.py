"""The "two-bus" network: over each timestep the wind at north supplies 20 MW and the gas
at north 20 MW. The variant adds a coal generator at south of 10 MW whose price keeps it
off."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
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
    solve,
)

_COAL = {
    "component_type": "Generator",
    "name": "coal",
    "bus": "south",
    "carrier": "coal",
    "p_nom": 10.0,
    "marginal_cost": 500.0,
}
_SNAPSHOTS = build_snapshots(2, 1)


def _solve_two_bus(
    client: httpx.Client,
    aliases: Aliases,
    project: str,
    *,
    derived_values: Mapping[str, str] | None = None,
    extra: Sequence[Mapping[str, Any]] = (),
    timesteps: Sequence[str] = _SNAPSHOTS,
) -> str:
    """Answers the ID of the run. ``derived_values`` maps each name to its expression, and
    is written after the solve, as a run's derived values are the network's current ones."""
    path = create_network(
        client,
        create_project(client, aliases, project),
        "two-bus",
        timesteps,
        [*build_template_components("two-bus"), *extra],
    )
    run_id = solve(client, path)
    if derived_values is not None:
        body = {
            "derived_values": [
                {"name": name, "expression": expression}
                for name, expression in derived_values.items()
            ]
        }
        response = client.put(f"{path}/derived-values", json=body)
        assert response.status_code == httpx.codes.OK, response.text
    return run_id


def _compare(client: httpx.Client, runs: Sequence[str], **query: Any) -> dict[str, Any]:
    response = client.post("/runs:compare", json={"runs": list(runs), **query})
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"] == "application/json"
    comparison: dict[str, Any] = response.json()
    return comparison


def _find_cells(
    comparison: dict[str, Any], measure: str, group: dict[str, str]
) -> list[dict[str, Any] | None]:
    (held,) = [held for held in comparison["measures"] if held["name"] == measure]
    (row,) = [row for row in held["rows"] if row["group"] == group]
    cells: list[dict[str, Any] | None] = row["cells"]
    return cells


def _find_results(comparison: dict[str, Any], name: str) -> list[dict[str, Any] | None]:
    (held,) = [held for held in comparison["derived_values"] if held["name"] == name]
    results: list[dict[str, Any] | None] = held["results"]
    return results


def _find_rows(
    comparison: dict[str, Any], name: str, component: str | None = None
) -> list[dict[str, Any] | None]:
    rows: list[dict[str, Any] | None] = []
    for result in _find_results(comparison, name):
        if result is None:
            rows.append(None)
            continue
        assert result["problem"] is None, result
        (row,) = [held for held in result["value"]["rows"] if held["component"] == component]
        rows.append(row)
    return rows


def _read_totals(cells: Sequence[dict[str, Any] | None]) -> list[float | None]:
    return [None if cell is None else cell["total"] for cell in cells]


def _read_values(cells: Sequence[dict[str, Any] | None]) -> list[list[float] | None]:
    return [None if cell is None else cell["values"] for cell in cells]


def _generator(name: str) -> dict[str, str]:
    return {"component_type": "Generator", "component": name}


def test_runs_on_different_networks_compare_with_what_one_lacks_as_a_gap(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    baseline = _solve_two_bus(
        client,
        aliases,
        "baseline",
        derived_values={"total": "sum(Generator.p)", "wind": 'sum(Generator[carrier="wind"].p)'},
    )
    variant = _solve_two_bus(
        client, aliases, "variant", derived_values={"total": "sum(Generator.p)"}, extra=[_COAL]
    )

    # Act
    comparison = _compare(client, [baseline, variant])

    # Assert
    assert [compared["run"]["id"] for compared in comparison["runs"]] == [baseline, variant]
    assert _read_totals(_find_rows(comparison, "total")) == pytest.approx([80.0, 80.0])
    assert _read_totals(_find_rows(comparison, "wind")) == [pytest.approx(40.0), None]
    supply = _find_cells(comparison, "supply", _generator("wind_north"))
    assert _read_totals(supply) == pytest.approx([40.0, 40.0])
    capacity = _find_cells(comparison, "optimal_capacity", _generator("coal"))
    assert _read_totals(capacity) == [None, pytest.approx(10.0)]


def test_derived_values_whose_names_differ_only_in_case_compare_as_one_under_the_first_name(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    baseline = _solve_two_bus(
        client, aliases, "baseline", derived_values={"total": "sum(Generator.p)"}
    )
    variant = _solve_two_bus(
        client, aliases, "variant", derived_values={"Total": "sum(Generator.p)"}
    )

    # Act
    comparison = _compare(client, [baseline, variant])

    # Assert
    assert [held["name"] for held in comparison["derived_values"]] == ["total"]
    assert _read_totals(_find_rows(comparison, "total")) == pytest.approx([80.0, 80.0])


def test_across_different_time_axes_only_a_value_without_time_compares(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    derived_values = {
        "total": "sum(Generator.p)",
        "per_generator": "sum(Generator.p, over=time)",
        "hourly": "sum(Generator.p, over=components)",
    }
    baseline = _solve_two_bus(client, aliases, "baseline", derived_values=derived_values)
    longer = _solve_two_bus(
        client, aliases, "longer", derived_values=derived_values, timesteps=build_snapshots(3, 1)
    )

    # Act
    comparison = _compare(client, [baseline, longer], over_time=True)

    # Assert
    assert comparison["timesteps"] is None
    cells = [
        cell
        for measure in comparison["measures"]
        for row in measure["rows"]
        for cell in row["cells"]
        if cell is not None
    ]
    assert cells
    assert all(cell["values"] is None for cell in cells), cells
    supply = _find_cells(comparison, "supply", _generator("wind_north"))
    assert _read_totals(supply) == pytest.approx([40.0, 60.0])
    assert _read_totals(_find_rows(comparison, "total")) == pytest.approx([80.0, 120.0])
    per_generator = _find_rows(comparison, "per_generator", "wind_north")
    assert _read_totals(per_generator) == pytest.approx([40.0, 60.0])
    hourly = _find_results(comparison, "hourly")
    assert hourly
    for result in hourly:
        assert result is not None
        assert result["value"] is None, result
        problem = result["problem"]
        assert problem["severity"] == "warning", result
        assert "different time axes" in problem["message"], result
        assert (problem["position"], problem["end"]) == (None, None), result


def test_runs_on_one_time_axis_keep_their_values_per_timestep(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    derived_values = {"hourly": "sum(Generator.p, over=components)"}
    baseline = _solve_two_bus(client, aliases, "baseline", derived_values=derived_values)
    variant = _solve_two_bus(
        client, aliases, "variant", derived_values=derived_values, extra=[_COAL]
    )

    # Act
    comparison = _compare(client, [baseline, variant], over_time=True)

    # Assert
    assert comparison["timesteps"] == _SNAPSHOTS
    supply = _find_cells(comparison, "supply", _generator("wind_north"))
    assert _read_values(supply) == [pytest.approx([20.0, 20.0])] * 2
    assert _read_values(_find_rows(comparison, "hourly")) == [pytest.approx([40.0, 40.0])] * 2


def test_runs_whose_labels_name_the_same_times_share_their_time_axis(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    baseline = _solve_two_bus(
        client, aliases, "baseline", timesteps=["2013-01-01T00:00:00", "2013-01-01T01:00:00"]
    )
    variant = _solve_two_bus(
        client, aliases, "variant", timesteps=["2013-01-01 00:00", "2013-01-01 01:00"]
    )

    # Act
    comparison = _compare(client, [baseline, variant], over_time=True)

    # Assert
    assert comparison["timesteps"] == ["2013-01-01T00:00:00", "2013-01-01T01:00:00"]


def test_measures_compare_by_group(client: httpx.Client, aliases: Aliases) -> None:
    # Arrange
    baseline = _solve_two_bus(client, aliases, "baseline")
    variant = _solve_two_bus(client, aliases, "variant", extra=[_COAL])

    # Act
    comparison = _compare(client, [baseline, variant], group_by=["carrier"])

    # Assert
    gas = _find_cells(comparison, "optimal_capacity", {"carrier": "gas"})
    assert _read_totals(gas) == pytest.approx([200.0, 200.0])
    coal = _find_cells(comparison, "optimal_capacity", {"carrier": "coal"})
    assert _read_totals(coal) == [None, pytest.approx(10.0)]


def test_a_comparison_naming_a_run_that_does_not_exist_is_404_run_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    baseline = _solve_two_bus(client, aliases, "baseline")

    # Act
    response = client.post("/runs:compare", json={"runs": [baseline, "no-such-run"]})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "run-not-found")


@pytest.mark.parametrize("repeats", [1, 2], ids=["one run", "the same run twice"])
def test_a_comparison_of_fewer_than_two_runs_is_422_validation_failed(
    client: httpx.Client, aliases: Aliases, repeats: int
) -> None:
    # Arrange
    baseline = _solve_two_bus(client, aliases, "baseline")

    # Act
    response = client.post("/runs:compare", json={"runs": [baseline] * repeats})

    # Assert
    assert_problem(response, httpx.codes.UNPROCESSABLE_ENTITY, "validation-failed")
