from __future__ import annotations

import tz_ps_pypsa  # noqa: F401  Registers the framework the fixture builds on.
from tz_ps_models import ValueKind

from tests.conftest import SolvedGenerators


def test_a_solved_version_reads_each_component_with_its_outputs_and_no_series(
    solved_generators: SolvedGenerators,
) -> None:
    # Arrange
    project = solved_generators()

    # Act
    no_series = project.get_network_no_series("baseline")

    # Assert
    full = project.get_network("baseline")
    assert [component.serialize_write_body() for component in no_series.components] == [
        component.serialize_write_body() for component in full.components
    ]
    assert [
        (component.name, parameter.attribute, parameter.values.tolist())
        for component in no_series.components
        for parameter in component.parameters
    ] == [
        (component.name, parameter.attribute, parameter.values.tolist())
        for component in full.components
        for parameter in component.parameters
        if parameter.value_kind is not ValueKind.SERIES
    ]
