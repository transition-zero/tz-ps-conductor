import httpx


def _read_figures(client: httpx.Client, framework: str) -> httpx.Response:
    return client.get(f"/frameworks/{framework}/figures")


def test_pypsa_answers_each_figure_with_its_expression_unit_and_kind(
    client: httpx.Client,
) -> None:
    # Act
    response = _read_figures(client, "pypsa")

    # Assert
    assert response.status_code == httpx.codes.OK, response.text
    assert response.headers["content-type"].startswith("application/json")
    figures = {figure["name"]: figure for figure in response.json()["figures"]}
    assert figures["curtailment"] == {
        "name": "curtailment",
        "expression": "sum(curtailment(Generator))",
        "unit": "MWh",
        "is_result_figure": True,
        "group_by": None,
    }
    assert figures["installed_generator_capacity_by_carrier"]["group_by"] == "carrier"
    assert figures["installed_generator_capacity_by_carrier"]["is_result_figure"] is False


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
