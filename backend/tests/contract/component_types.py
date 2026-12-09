import httpx2
import pytest


def _read_display_names(client: httpx2.Client, framework: str, url_token: str) -> dict[str, str]:
    response = client.get(f"/frameworks/{framework}/component-types/{url_token}")
    assert response.status_code == httpx2.codes.OK, response.text
    return {field["name"]: field["display_name"] for field in response.json()["fields"]}


def test_a_pypsa_field_answers_its_curated_name_or_its_key_title_cased(
    client: httpx2.Client,
) -> None:
    # Act
    generator = _read_display_names(client, "pypsa", "generators")
    line = _read_display_names(client, "pypsa", "lines")

    # Assert
    assert generator["p_nom"] == "Capacity"
    assert generator["p_nom_extendable"] == "Extendable"
    assert generator["p_max_pu"] == "Availability"
    assert line["s_nom"] == "Thermal rating"
    assert line["x_pu"] == "X Pu"


def test_a_global_constraint_sense_answers_its_three_comparators_and_a_free_field_none(
    client: httpx2.Client,
) -> None:
    # Act
    response = client.get("/frameworks/pypsa/component-types/global_constraints")

    # Assert
    assert response.status_code == httpx2.codes.OK, response.text
    fields = {field["name"]: field for field in response.json()["fields"]}
    assert fields["sense"]["allowed_values"] == [
        {"value": "<=", "label": None},
        {"value": ">=", "label": None},
        {"value": "==", "label": None},
    ]
    assert fields["constant"]["allowed_values"] is None


@pytest.mark.calliope
def test_a_calliope_field_answers_its_curated_name_its_schema_title_or_its_key(
    client: httpx2.Client,
) -> None:
    # Act
    techs = _read_display_names(client, "calliope", "techs")

    # Assert
    assert techs["flow_cap_max"] == "Max flow capacity"
    assert techs["carrier_in"] == "Input carrier"
    assert techs["source_cap_equals_flow_cap"] == "Source capacity equals flow capacity"
    assert techs["timestep_cluster"] == "Timestep cluster"
