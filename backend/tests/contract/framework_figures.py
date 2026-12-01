from dataclasses import replace

import httpx
import pytest
from fastapi.testclient import TestClient
from tz_ps_expressions import FIGURES, Figure, find_figure
from tz_ps_http import routes

_EMISSIONS = (
    "sum(where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))"
)

_FIGURES_URL = "/api/frameworks/pypsa/figures"


def _hash_of(name: str) -> str:
    """The registry's own digest: the contract says what it is for, and rung 1's tests
    hold how it is built."""
    figure = find_figure(name)
    assert figure is not None
    return figure.hash_expression()


def _read_figures(client: httpx.Client, framework: str) -> httpx.Response:
    return client.get(f"/frameworks/{framework}/figures")


def test_pypsa_answers_every_figure_in_the_order_they_are_declared(
    client: httpx.Client,
) -> None:
    # Act
    response = _read_figures(client, "pypsa")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {
        "figures": [
            {
                "name": "co2_emissions",
                "expression": _EMISSIONS,
                "unit": "t",
                "is_result_figure": True,
                "group_by": None,
                "aggregate": None,
                "hash": _hash_of("co2_emissions"),
                "component_tokens": ["generators"],
            },
            {
                "name": "curtailment",
                "expression": "sum(curtailment(Generator))",
                "unit": "MWh",
                "is_result_figure": True,
                "group_by": None,
                "aggregate": None,
                "hash": _hash_of("curtailment"),
                "component_tokens": ["generators"],
            },
            {
                "name": "peak_line_loading",
                "expression": "max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
                "unit": "p.u.",
                "is_result_figure": True,
                "group_by": None,
                "aggregate": None,
                "hash": _hash_of("peak_line_loading"),
                "component_tokens": ["lines"],
            },
            {
                "name": "installed_generator_capacity_by_carrier",
                "expression": "Generator.p_nom",
                "unit": "MW",
                "is_result_figure": False,
                "group_by": "carrier",
                "aggregate": "sum",
                "hash": _hash_of("installed_generator_capacity_by_carrier"),
                "component_tokens": ["generators"],
            },
            {
                "name": "installed_storage_capacity_by_carrier",
                "expression": "StorageUnit.p_nom",
                "unit": "MW",
                "is_result_figure": False,
                "group_by": "carrier",
                "aggregate": "sum",
                "hash": _hash_of("installed_storage_capacity_by_carrier"),
                "component_tokens": ["storage_units"],
            },
        ]
    }


def test_the_figures_read_answers_304_for_the_etag_it_served(client: httpx.Client) -> None:
    # Arrange
    served = _read_figures(client, "pypsa")

    # Act
    again = client.get(
        "/frameworks/pypsa/figures", headers={"If-None-Match": served.headers["ETag"]}
    )

    # Assert
    assert again.status_code == httpx.codes.NOT_MODIFIED, again.text
    assert again.headers["Cache-Control"] == "no-cache"


def test_a_reworded_expression_answers_the_body_again_for_the_etag_it_served(
    in_process_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A release can reword a figure while the framework's own revision stays as it was, so
    the figures alone move the ETag. Only the expression moves here: every figure, its name
    and its place stay, so an ETag over the names alone fails this."""
    # Arrange
    served = in_process_client.get(_FIGURES_URL)
    assert served.status_code == httpx.codes.OK, served.text
    reworded: list[Figure] = [replace(FIGURES[0], expression="sum(0)"), *FIGURES[1:]]
    monkeypatch.setattr(routes, "list_framework_figures", lambda framework: reworded)

    # Act
    again = in_process_client.get(_FIGURES_URL, headers={"If-None-Match": served.headers["ETag"]})

    # Assert
    assert again.status_code == httpx.codes.OK, again.text
    assert again.headers["ETag"] != served.headers["ETag"]
    answered = again.json()["figures"]
    assert [held["name"] for held in answered] == [figure.name for figure in FIGURES]
    assert answered[0]["expression"] == "sum(0)"


def test_a_framework_this_deployment_has_not_installed_is_a_404(client: httpx.Client) -> None:
    # Act
    response = _read_figures(client, "nonesuch")

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.json()["type"].endswith("/framework-not-found")
