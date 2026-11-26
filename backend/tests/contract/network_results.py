"""The "single-snapshot expansion" network is one bus with a 30 MW load and a gas
generator whose capacity costs 10 per MW, so its results hold a p_nom_opt constant and a p
series of one value. The "single-snapshot dispatch" network over two timesteps, with a
p_set of 30 then 20 for its load, holds a p series of two values."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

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

_NEVER_HELD = "0123456789abcdef"
_GAS_FLOOR = {"name": "gas_floor", "expression": 'sum(Generator[name="gas"].p_nom) >= 40'}


def _create_expansion(client: httpx.Client, aliases: Aliases) -> str:
    return create_network(
        client,
        create_project(client, aliases, "expansion"),
        "baseline",
        ["t0"],
        build_template_components("single-snapshot expansion"),
    )


def _create_dispatch(client: httpx.Client, aliases: Aliases) -> str:
    path = create_network(
        client,
        create_project(client, aliases, "dispatch"),
        "baseline",
        ["t0", "t1"],
        build_template_components("single-snapshot dispatch"),
    )
    write_series(client, path, "loads/p_set/demand", [30.0, 20.0])
    return path


def _read_results(client: httpx.Client, path: str, **params: str) -> dict[str, Any]:
    response = client.get(f"{path}/results", params=params)
    assert response.status_code == httpx.codes.OK, response.text
    results: dict[str, Any] = response.json()
    return results


def _build_held_by_identity(outputs: dict[str, Any]) -> dict[tuple[str, str, str], Any]:
    return {
        (token, attribute, component): value
        for token, attributes in outputs.items()
        for attribute, components in attributes.items()
        for component, value in components.items()
    }


def test_results_without_series_keep_the_whole_results_with_a_one_value_series_as_a_constant(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_expansion(client, aliases)
    constrained = client.put(f"{path}/constraints", json={"constraints": [_GAS_FLOOR]})
    assert constrained.status_code == httpx.codes.OK, constrained.text
    solve(client, path)
    whole = _read_results(client, path)

    # Act
    slim = _read_results(client, path, series="false")

    # Assert
    assert whole["constraints"], "the results hold no constraint, so this test proves nothing"
    for key in ("version_id", "authoring_run_id", "objective", "snapshots", "constraints"):
        assert slim[key] == whole[key], key
    held = _build_held_by_identity(whole["outputs"])
    assert any(isinstance(value, list) and len(value) == 1 for value in held.values()), held
    expected = {
        identity: value[0] if isinstance(value, list) else value
        for identity, value in held.items()
        if not isinstance(value, list) or len(value) == 1
    }
    assert _build_held_by_identity(slim["outputs"]) == expected
    gas = {
        attribute: slim["outputs"]["generators"][attribute]["gas"]
        for attribute in ("p_nom_opt", "p")
    }
    assert gas == {"p_nom_opt": pytest.approx(40.0), "p": pytest.approx(30.0)}


def test_a_solved_networks_results_report_the_constraints_and_global_constraints_of_its_run(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = create_network(
        client,
        create_project(client, aliases, "gas-carrier"),
        "baseline",
        ["t0"],
        build_template_components("gas-carrier expansion"),
    )
    constraints = [_GAS_FLOOR, {"name": "each_gas", "expression": "Generator.p_nom >= 40"}]
    constrained = client.put(f"{path}/constraints", json={"constraints": constraints})
    assert constrained.status_code == httpx.codes.OK, constrained.text
    run_id = solve(client, path)
    response = client.get(f"/runs/{run_id}/results")
    assert response.status_code == httpx.codes.OK, response.text
    of_run = response.json()

    # Act
    of_network = _read_results(client, path)

    # Assert
    assert [held["name"] for held in of_run["constraints"]] == ["gas_floor", "each_gas"]
    assert [held["name"] for held in of_run["global_constraints"]] == ["gas_max", "gas_min"]
    assert of_network["constraints"] == of_run["constraints"]
    assert of_network["global_constraints"] == of_run["global_constraints"]


def test_results_without_series_leave_out_a_series_of_more_than_one_value(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    whole = _read_results(client, path)

    # Act
    slim = _read_results(client, path, series="false")

    # Assert
    longer = {
        identity
        for identity, value in _build_held_by_identity(whole["outputs"]).items()
        if isinstance(value, list) and len(value) > 1
    }
    assert longer, "the results hold no series of more than one value, so this test proves nothing"
    assert not longer & set(_build_held_by_identity(slim["outputs"]))


def test_results_without_series_of_a_named_version_name_that_version(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)
    solve(client, path)
    solved = read_current_version(client, path)
    write_series(client, path, "loads/p_set/demand", [35.0, 25.0])
    solve(client, path)
    assert _read_results(client, path, series="false")["version_id"] != solved

    # Act
    slim = _read_results(client, path, series="false", version=solved)

    # Assert
    assert slim["version_id"] == solved


def test_results_without_series_of_a_network_no_solve_wrote_are_409_network_not_solved(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)

    # Act
    response = client.get(f"{path}/results", params={"series": "false"})

    # Assert
    assert_problem(response, httpx.codes.CONFLICT, "network-not-solved")


def test_results_without_series_of_a_version_the_network_never_held_are_404_version_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    path = _create_dispatch(client, aliases)

    # Act
    response = client.get(f"{path}/results", params={"series": "false", "version": _NEVER_HELD})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "version-not-found")


def test_results_without_series_of_a_network_that_does_not_exist_are_404_network_not_found(
    client: httpx.Client, aliases: Aliases
) -> None:
    # Arrange
    project = create_project(client, aliases, "empty")

    # Act
    response = client.get(f"/projects/{project}/networks/ghost/results", params={"series": "false"})

    # Assert
    assert_problem(response, httpx.codes.NOT_FOUND, "network-not-found")
