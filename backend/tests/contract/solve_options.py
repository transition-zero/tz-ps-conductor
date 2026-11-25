from typing import Any

import httpx
import linopy

_PATH = "/frameworks/pypsa/solve-options"


def _read_options(client: httpx.Client) -> dict[str, dict[str, Any]]:
    response = client.get(_PATH)
    assert response.status_code == httpx.codes.OK, response.text
    return {option["name"]: option for option in response.json()["items"]}


def test_the_solve_options_are_listed_in_their_order(client: httpx.Client) -> None:
    # Act
    options = _read_options(client)

    # Assert
    assert list(options) == [
        "solver",
        "algorithm",
        "threads",
        "crossover",
        "time_limit",
        "mip_gap",
        "solver_options",
        "pass_names_to_solver",
        "limits_as_bounds",
        "sparse_kirchhoff",
        "include_objective_constant",
        "linearized_unit_commitment",
        "transmission_losses",
        "assign_all_duals",
        "compute_infeasibilities",
    ]


def test_the_solver_is_a_string_defaulting_to_highs_offering_the_solvers_licensed_here(
    client: httpx.Client,
) -> None:
    # Act
    solver = _read_options(client)["solver"]

    # Assert
    assert (solver["value_type"], solver["default"]) == ("string", "highs"), solver
    assert solver["allowed_values"] == list(linopy.licensed_solvers), solver


def test_the_algorithm_offers_the_highs_algorithms_with_no_default_only_when_the_solver_is_highs(
    client: httpx.Client,
) -> None:
    # Act
    algorithm = _read_options(client)["algorithm"]

    # Assert
    assert algorithm["allowed_values"] == ["simplex", "ipm", "ipx", "hipo", "pdlp"], algorithm
    assert algorithm.get("default") is None, algorithm
    assert algorithm["applies_when"] == [{"option": "solver", "values": ["highs"]}], algorithm


def test_the_raw_solver_options_accept_only_their_keys_only_when_the_solver_is_highs(
    client: httpx.Client,
) -> None:
    # Act
    solver_options = _read_options(client)["solver_options"]

    # Assert
    assert solver_options["allowed_keys"] == [
        "presolve",
        "parallel",
        "simplex_strategy",
        "simplex_scale_strategy",
        "primal_feasibility_tolerance",
        "dual_feasibility_tolerance",
        "ipm_optimality_tolerance",
        "mip_feasibility_tolerance",
        "mip_abs_gap",
        "random_seed",
        "qp_regularization_value",
    ], solver_options
    assert solver_options["applies_when"] == [{"option": "solver", "values": ["highs"]}]


def test_each_boolean_option_states_its_default(client: httpx.Client) -> None:
    # Arrange
    expected = {
        "pass_names_to_solver": False,
        "limits_as_bounds": False,
        "sparse_kirchhoff": True,
        "include_objective_constant": False,
        "assign_all_duals": True,
    }

    # Act
    options = _read_options(client)

    # Assert
    found = {name: (options[name]["value_type"], options[name]["default"]) for name in expected}
    assert found == {name: ("boolean", default) for name, default in expected.items()}


def test_each_option_carries_the_label_a_client_shows(client: httpx.Client) -> None:
    # Arrange
    expected = {
        "solver": "Solver",
        "algorithm": "Algorithm",
        "mip_gap": "MIP gap",
        "linearized_unit_commitment": "Linearised unit commitment",
    }

    # Act
    options = _read_options(client)

    # Assert
    assert {name: options[name]["label"] for name in expected} == expected


def test_the_solve_options_are_revalidated_before_reuse_and_answer_304_while_current(
    client: httpx.Client,
) -> None:
    # Arrange
    first = client.get(_PATH)

    # Act
    again = client.get(_PATH, headers={"If-None-Match": first.headers["ETag"]})

    # Assert
    assert first.headers["Cache-Control"] == "no-cache"
    assert again.status_code == httpx.codes.NOT_MODIFIED
    assert again.content == b""


def test_the_solve_options_of_a_framework_this_deployment_lacks_are_404_framework_not_found(
    client: httpx.Client,
) -> None:
    # Act
    response = client.get("/frameworks/genx/solve-options")

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"] == "application/problem+json"
    assert response.json()["type"] == "/problems/framework-not-found"
