"""Every declared figure must name only what its framework declares, because the server
now owns these expressions: a misspelt name would reach a tile as a dash with no remedy,
where the frontend's own copy was at least read by the editor.
"""

from __future__ import annotations

import pytest

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
import tz_ps_pypsa  # noqa: F401
from tz_ps_expressions import (
    FIGURES,
    Figure,
    iterate_references,
    list_framework_figures,
    parse_derived_value,
)
from tz_ps_models import DerivedValue, ProblemSeverity
from tz_ps_models.expressions import Quantity

from tz_ps_conductor.expression_checks import list_derived_value_problems
from tz_ps_conductor.network import Network


def _list_component_types(expression: str) -> set[str]:
    return {
        reference.component_type
        for reference in iterate_references(parse_derived_value(expression))
        if isinstance(reference, Quantity)
    }


def _build_pypsa_network() -> Network:
    network = Network(name="figures", framework="pypsa")
    network.timesteps = ["t0", "t1"]
    network.add_component("Carrier", "gas", co2_emissions=0.2)
    network.add_component("Bus", "b0", v_nom=380)
    network.add_component("Bus", "b1", v_nom=380)
    network.add_component("Generator", "ccgt", bus="b0", carrier="gas", p_nom=100.0, efficiency=0.5)
    network.add_component("Line", "b0-b1", bus0="b0", bus1="b1", s_nom=50.0)
    return network


@pytest.mark.parametrize("figure", FIGURES, ids=lambda figure: figure.name)
def test_every_figure_s_expression_names_only_what_pypsa_declares(figure: Figure) -> None:
    # Arrange
    network = _build_pypsa_network()

    # Act
    problems = list_derived_value_problems(
        network.model, [DerivedValue(name=figure.name, expression=figure.expression)]
    )

    # Assert
    errors = [problem.message for problem in problems if problem.severity is ProblemSeverity.ERROR]
    assert errors == []


def test_a_grouped_figure_s_key_is_an_attribute_its_components_hold() -> None:
    network = _build_pypsa_network()

    for figure in list_framework_figures("pypsa"):
        if figure.group_by is None:
            continue
        for component_type in _list_component_types(figure.expression):
            declared = network.model.framework.get_component_type(component_type)
            assert declared.find_parameter_type(figure.group_by) is not None, (
                f"{component_type} holds no {figure.group_by!r}"
            )
