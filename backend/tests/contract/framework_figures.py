import httpx

_EMISSIONS = (
    "sum(where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions))"
)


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
            },
            {
                "name": "curtailment",
                "expression": "sum(curtailment(Generator))",
                "unit": "MWh",
                "is_result_figure": True,
                "group_by": None,
                "aggregate": None,
            },
            {
                "name": "peak_line_loading",
                "expression": "max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
                "unit": "p.u.",
                "is_result_figure": True,
                "group_by": None,
                "aggregate": None,
            },
            {
                "name": "installed_generator_capacity_by_carrier",
                "expression": "Generator.p_nom",
                "unit": "MW",
                "is_result_figure": False,
                "group_by": "carrier",
                "aggregate": "sum",
            },
            {
                "name": "installed_storage_capacity_by_carrier",
                "expression": "StorageUnit.p_nom",
                "unit": "MW",
                "is_result_figure": False,
                "group_by": "carrier",
                "aggregate": "sum",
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


def test_a_framework_this_deployment_has_not_installed_is_a_404(client: httpx.Client) -> None:
    # Act
    response = _read_figures(client, "nonesuch")

    # Assert
    assert response.status_code == httpx.codes.NOT_FOUND, response.text
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.json()["type"].endswith("/framework-not-found")
