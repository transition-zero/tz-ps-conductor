"""Calliope's answers about one reference, given as a ``Quantity`` with no expression text,
as the shared check gives them."""

from __future__ import annotations

from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.constraints import ConstraintLookup
from tz_ps_models.expressions import Filter, Quantity


def _build_quantity(
    component_type: str = "TechNode", attribute: str = "flow_cap", *filters: Filter
) -> Quantity:
    return Quantity(
        component_type,
        filters,
        attribute,
        position=0,
        component_type_position=0,
        attribute_position=len(component_type) + 1,
        end=len(component_type) + 1 + len(attribute),
    )


def test_a_type_that_holds_no_quantity_is_refused_without_a_network() -> None:
    # Act
    problems = ConstraintLookup(None).list_reference_problems(_build_quantity("Bus", "flow_cap"))

    # Assert
    assert [problem.message for problem in problems] == [
        "Calliope has no quantity on `Bus`. Use `TechNode` or `Tech`."
    ]


def test_an_unknown_quantity_is_refused_without_a_network() -> None:
    # Act
    problems = ConstraintLookup(None).list_reference_problems(_build_quantity(attribute="flow_cop"))

    # Assert
    assert [problem.message for problem in problems] == [
        "Calliope has no quantity `flow_cop`. Use `flow_cap`, `storage_cap`, `flow_out` "
        "or `flow_in`."
    ]


def test_an_unknown_filter_key_is_refused_without_a_network() -> None:
    # Arrange
    wanted = Filter("carier", ("power",), 13, end=28)

    # Act
    problems = ConstraintLookup(None).list_reference_problems(
        _build_quantity("TechNode", "flow_cap", wanted)
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "`flow_cap` cannot be filtered by `carier`. Use `name`, `nodes`, `techs` or `carriers`."
    ]


def test_a_framework_answers_a_constraint_lookup_for_no_network() -> None:
    # Act
    lookup = CalliopeFramework().find_constraint_lookup(None)

    # Assert
    assert not lookup.has_network()
    assert lookup.list_matches(_build_quantity()) == []
