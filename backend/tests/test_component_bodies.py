from __future__ import annotations

import json
import math
from typing import Any

import pytest
from tz_ps_models import NetworkNoSeries, network_no_series
from tz_ps_models.component_bodies import serialize_write_bodies
from tz_ps_models.component_selection import ComponentSelection
from tz_ps_models.errors import UndeclaredComponentWarning
from tz_ps_models.network import parse_network_without_series
from tz_ps_pypsa.models import Generator

from tests.conftest import SolvedGenerators
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_CAPITAL_COST_CURVE = {"0": 0.0, "500": 400000.0}


def _save_varied_network() -> Project:
    network = Network(name="varied", framework="pypsa")
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0", v_nom=380)
    network.add_component(
        Generator(
            name="gas",
            bus="b0",
            p_nom=100.0,
            p_nom_max=math.inf,
            capital_cost=_CAPITAL_COST_CURVE,
            unmapped={"zone": "north", "weight": math.nan},
        )
    )
    network.add_component("Generator", "wind", bus="b0", p_nom_extendable=True, p_max_pu=[0.3, 0.7])
    project = Project.create("acme")
    project.save_network(network, title="v1")
    return project


def _dump(bodies: list[dict[str, Any]]) -> list[str]:
    """As text in the order given, so a float read back as an integer, or a key in another
    place, is a difference."""
    return [json.dumps(body) for body in bodies]


def _dump_model_bodies(no_series: NetworkNoSeries) -> list[str]:
    return _dump([component.serialize_write_body() for component in no_series.components])


def test_each_body_is_the_write_body_of_the_component_it_names() -> None:
    # Arrange
    no_series = _save_varied_network().get_network_no_series("varied")

    # Act
    bodies = no_series.bodies

    # Assert
    assert _dump(list(bodies)) == _dump_model_bodies(no_series)


def test_a_page_holds_the_write_bodies_of_its_components_and_counts_every_match() -> None:
    # Arrange
    page = ComponentSelection("Generator", limit=1, offset=1)
    no_series = _save_varied_network().get_network_no_series("varied", components=page)

    # Act
    bodies = no_series.bodies

    # Assert
    assert _dump(list(bodies)) == _dump_model_bodies(no_series)
    assert no_series.component_total == 2


def test_a_solved_version_keeps_the_outputs_its_model_keeps(
    solved_generators: SolvedGenerators,
) -> None:
    # Arrange
    no_series = solved_generators().get_network_no_series("baseline")

    # Act
    bodies = no_series.bodies

    # Assert
    assert _dump(list(bodies)) == _dump_model_bodies(no_series)


def test_the_bodies_are_read_with_no_model_of_a_component(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    project = _save_varied_network()

    def refuse(document: Any) -> None:
        raise AssertionError("a model was built")

    monkeypatch.setattr(network_no_series, "parse_network_without_series", refuse)

    # Act
    bodies = project.get_network_no_series("varied").bodies

    # Assert
    assert [body["name"] for body in bodies] == ["b0", "gas", "wind"]


def test_a_component_holding_an_undeclared_attribute_keeps_its_generic_key_order() -> None:
    # Arrange
    document = {
        "name": "varied",
        "project_name": "acme",
        "framework_name": "pypsa",
        "status": "not_run",
        "metadata": {},
        "timesteps": [],
        "components": [
            {"name": "gas", "component_type": "Generator", "p_nom": 1.0, "bus": "b0", "x_new": 2.0},
            {"name": "wind", "component_type": "Generator", "p_nom": 1.0, "bus": "b0"},
        ],
        "parameters": [],
    }
    with pytest.warns(UndeclaredComponentWarning):
        model = parse_network_without_series(document)

    # Act
    with pytest.warns(UndeclaredComponentWarning):
        bodies = serialize_write_bodies(document)

    # Assert
    assert _dump(list(bodies)) == _dump(
        [component.serialize_write_body() for component in model.components]
    )


def test_a_document_holding_unspelled_numbers_writes_as_its_model_writes_it() -> None:
    # Arrange
    document = {
        "name": "varied",
        "project_name": "acme",
        "framework_name": "pypsa",
        "status": "not_run",
        "metadata": {},
        "timesteps": [],
        "components": [
            {
                "name": "gas",
                "component_type": "Generator",
                "bus": "b0",
                "p_nom_max": math.inf,
                "marginal_cost": math.nan,
                "p_nom_extendable": True,
                "min_up_time": 2,
                "unmapped": {"weight": math.nan, "zone": "north", "rank": 3},
            },
        ],
        "parameters": [],
    }
    model = parse_network_without_series(document)

    # Act
    bodies = serialize_write_bodies(document)

    # Assert
    assert _dump(list(bodies)) == _dump(
        [component.serialize_write_body() for component in model.components]
    )
