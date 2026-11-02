from __future__ import annotations

import json
import math
from typing import Any

from tz_ps_models.component_selection import ComponentSelection
from tz_ps_pypsa.models import Generator

from tests.conftest import SolvedGenerators
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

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
    """As text, so an integer read back where the model writes a float is a difference."""
    return [json.dumps(body, sort_keys=True) for body in bodies]


def _dump_model_bodies(project: Project, name: str, **read: Any) -> list[str]:
    no_series = project.get_network_no_series(name, **read)
    return _dump([component.serialize_write_body() for component in no_series.components])


def test_each_body_is_the_write_body_of_the_component_it_names() -> None:
    # Arrange
    project = _save_varied_network()

    # Act
    bodies = project.get_component_bodies("varied")

    # Assert
    assert _dump(list(bodies.bodies)) == _dump_model_bodies(project, "varied")


def test_a_page_holds_the_write_bodies_of_its_components_and_counts_every_match() -> None:
    # Arrange
    project = _save_varied_network()
    page = ComponentSelection("Generator", limit=1, offset=1)

    # Act
    bodies = project.get_component_bodies("varied", components=page)

    # Assert
    assert _dump(list(bodies.bodies)) == _dump_model_bodies(project, "varied", components=page)
    assert bodies.component_total == 2


def test_a_solved_version_keeps_the_outputs_its_model_keeps(
    solved_generators: SolvedGenerators,
) -> None:
    # Arrange
    project = solved_generators()

    # Act
    bodies = project.get_component_bodies("baseline")

    # Assert
    assert _dump(list(bodies.bodies)) == _dump_model_bodies(project, "baseline")
    assert (
        bodies.record.version.version_id
        == project.get_network_record("baseline").version.version_id
    )
