from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_files_pypsa.pypsa_network import build_pypsa_network
from tz_ps_models import (
    ComponentModel,
    Framework,
    NetworkModel,
    UnknownComponentTypeError,
    UnknownFrameworkError,
)
from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network

from tests.acceptance.dsl.templates import SINGLE_SNAPSHOT_DISPATCH
from tests.support.api_client import build_component_bodies


def test_the_plural_url_spelling_is_not_the_data_models_spelling() -> None:
    # Arrange
    framework = Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)

    # Act
    with pytest.raises(UnknownComponentTypeError):
        framework.get_component_type("buses")

    # Assert
    assert framework.get_component_type("Bus").url_token == "buses"


def test_a_framework_nobody_registered_is_refused_as_a_value_error() -> None:
    # Act
    with pytest.raises(UnknownFrameworkError) as refused:
        Framework.get("acme-fw")

    # Assert
    assert isinstance(refused.value, ValueError)


def test_a_solved_network_carries_the_snapshot_it_was_solved_against() -> None:
    # Arrange
    network = NetworkModel(name="baseline", framework_name=tz_ps_pypsa.FRAMEWORK_NAME)
    for attributes in build_component_bodies(SINGLE_SNAPSHOT_DISPATCH):
        # Splatted rather than passed as keywords: ComponentModel carries its attributes
        # as extras, which a keyword call cannot express to the type checker.
        network.add_or_replace(ComponentModel(**attributes))
    pypsa_network = build_pypsa_network(network)
    pypsa_network.optimize(include_objective_constant=False)
    outcome = SolveMeasurements(objective=float(pypsa_network.objective or 0.0), seconds=0.0)

    # Act
    solved = build_solved_network(network, pypsa_network, outcome)

    # Assert
    assert solved.document["timesteps"] == ["now"]
