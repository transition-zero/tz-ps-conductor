from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    CustomConstraint,
    DerivedValue,
    DimensionLabel,
    InvalidConstraintsError,
    InvalidDerivedValuesError,
    NetworkDimension,
    ProblemSeverity,
)

from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.5, 0.5)},
)

_LABELLED_CONSTRAINT = CustomConstraint(
    name="floor", expression='sum(Generator[scenario="high"].p_nom) >= 1'
)

_TWO_LABELS = DerivedValue(
    name="spread",
    expression='sum(Generator[scenario="low"].p - Generator[scenario="high"].p)',
)

_ONE_LABEL = DerivedValue(name="high", expression='sum(Generator[scenario="high"].p)')


def _build_network(dimensions: tuple[NetworkDimension, ...] = (_SCENARIOS,)) -> Network:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=1.0)
    network.add_component("Generator", "gas", bus="bus", p_nom=10.0, marginal_cost=60.0)
    network.add_component("Generator", "coal", bus="bus", p_nom=10.0, marginal_cost=80.0)
    network.dimensions = dimensions
    return network


class TestACustomConstraintThatNamesALabel:
    def test_the_check_refuses_it_and_says_a_constraint_names_no_label_yet(self) -> None:
        network = _build_network()

        check = network.build_constraint_check([_LABELLED_CONSTRAINT])

        (problem,) = check.problems
        assert problem.severity is ProblemSeverity.ERROR
        assert problem.message == (
            "A custom constraint cannot name a label yet, as "
            '`Generator[scenario="…"]` does. Remove `scenario` from the filter.'
        )
        assert (problem.position, problem.end) == (14, 29)

    def test_the_check_of_a_stored_network_refuses_it(self) -> None:
        _build_network().save(title="v1")

        check = Project.get("Demo").check_constraints("one-bus", [_LABELLED_CONSTRAINT])

        (problem,) = check.problems
        assert "cannot name a label yet" in problem.message

    def test_a_save_refuses_it(self) -> None:
        network = _build_network()
        network.constraints = [_LABELLED_CONSTRAINT]

        with pytest.raises(InvalidConstraintsError, match="cannot name a label yet"):
            network.save(title="v1")

    def test_a_network_with_no_dimension_refuses_the_key_as_it_did(self) -> None:
        network = _build_network(dimensions=())

        check = network.build_constraint_check([_LABELLED_CONSTRAINT])

        (problem,) = check.problems
        assert "cannot name a label yet" not in problem.message
        assert "`scenario`" in problem.message


class TestADerivedValueThatNamesTwoLabelsOfOneDimension:
    def test_the_check_of_a_stored_network_refuses_it_as_the_calculation_does(self) -> None:
        _build_network().save(title="v1")

        ((problems, _),) = Project.get("Demo").list_checked_derived_values("one-bus", [_TWO_LABELS])

        (problem,) = problems
        assert problem.severity is ProblemSeverity.ERROR
        assert "One formula reads one label of `scenario`" in problem.message
        assert problem.name == "spread"

    def test_a_save_refuses_it(self) -> None:
        network = _build_network()
        network.derived_values = [_TWO_LABELS]

        with pytest.raises(InvalidDerivedValuesError, match="One formula reads one label"):
            network.save(title="v1")

    def test_a_derived_value_that_names_one_label_is_kept(self) -> None:
        network = _build_network()
        network.derived_values = [_ONE_LABEL]

        network.save(title="v1")

        ((problems, _),) = Project.get("Demo").list_checked_derived_values("one-bus", [_ONE_LABEL])
        assert problems == []
