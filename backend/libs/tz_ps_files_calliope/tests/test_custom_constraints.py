from __future__ import annotations

import pytest
from tz_ps_calliope import CalliopeFramework
from tz_ps_files_calliope.constraint_refusals import UnresolvedConstraintsError
from tz_ps_files_calliope.custom_constraints import build_compiled_constraints
from tz_ps_files_calliope.loader import load_calliope_model
from tz_ps_models import CustomConstraint, NetworkModel
from tz_ps_testing.paths import BACKEND

FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"


def _load_with_constraint(name: str, expression: str) -> NetworkModel:
    model = CalliopeFramework().import_network(load_calliope_model(FIXTURES / "national_scale.nc"))
    model.constraints = (CustomConstraint(name=name, expression=expression),)
    return model


def test_a_constraint_with_no_variable_is_refused_naming_it() -> None:
    # Arrange
    model = _load_with_constraint("nothing", 'sum(TechNode[techs="ghost"].flow_cap) <= 5')

    # Act
    with pytest.raises(UnresolvedConstraintsError) as raised:
        build_compiled_constraints(model)

    # Assert
    assert [refusal.name for refusal in raised.value.refusals] == ["nothing"]
    assert "`nothing`" in str(raised.value)


def test_a_sum_of_total_timestep_weight_alone_is_refused() -> None:
    # Arrange
    model = _load_with_constraint("weight_only", "sum(total_timestep_weight()) <= 1")

    # Act
    with pytest.raises(UnresolvedConstraintsError) as raised:
        build_compiled_constraints(model)

    # Assert
    assert [refusal.name for refusal in raised.value.refusals] == ["weight_only"]
    assert "`weight_only`" in str(raised.value)


@pytest.mark.parametrize("window", ["day", "month", "rolling(2)"])
def test_a_window_is_refused_naming_the_window(window: str) -> None:
    # Arrange
    model = _load_with_constraint("windowed", f"sum(TechNode.flow_out, over={window}) <= 5")

    # Act
    with pytest.raises(UnresolvedConstraintsError) as raised:
        build_compiled_constraints(model)

    # Assert
    assert [refusal.name for refusal in raised.value.refusals] == ["windowed"]
    assert f"uses `over={window}`, and Calliope cannot build a window yet" in str(raised.value)
