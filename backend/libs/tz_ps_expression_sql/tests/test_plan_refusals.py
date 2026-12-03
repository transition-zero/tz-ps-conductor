"""What only the network says, which the formula's shape alone cannot refuse."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_expression_sql import AggregatePlan, UnsupportedPart

BuildPlan = Callable[[str], "AggregatePlan | UnsupportedPart"]

REFUSED = [
    pytest.param(
        "sum(where(Generator.p > 0, curtailment(Generator), Generator.p_nom))",
        "reads a value every component shares",
        id="a-branch-reads-a-shared-value",
    ),
    pytest.param(
        "sum(supply() + Generator.p_nom - Link.p_nom)",
        "reading several component types beside 2 values reading one each",
        id="several-types-beside-two-single-ones",
    ),
    pytest.param(
        "mean(opex())",
        "a mean of opex with no selection, which several component types hold",
        id="a-mean-of-opex-of-several-types",
    ),
    pytest.param(
        "mean(opex(Generator['g0']))",
        "a mean of opex of one named component",
        id="once-charged-one-name",
    ),
]


@pytest.mark.parametrize(("text", "reason"), REFUSED)
def test_a_formula_the_network_refuses_names_what_stops_it(
    text: str, reason: str, build_plan: BuildPlan
) -> None:
    found = build_plan(text)

    assert isinstance(found, UnsupportedPart)
    assert reason in found.reason


def test_a_plan_names_the_leaves_the_formula_reads(build_plan: BuildPlan) -> None:
    """``supply`` is read where it sits; the marginal cost is one number per component and
    travels with the statement."""
    found = build_plan("sum(supply(Generator) * Generator.marginal_cost)")

    assert isinstance(found, AggregatePlan)
    assert [leaf.name for leaf in found.stored] == ["supply"]
    assert [leaf.alias for leaf in found.given] == ["given_0"]


def test_a_plan_over_time_carries_the_snapshot_weighting(build_plan: BuildPlan) -> None:
    found = build_plan("sum(Generator.p)")

    assert isinstance(found, AggregatePlan)
    assert found.weighting == (1.0, 2.0, 1.0, 3.0)
    assert found.hours == 0


def test_a_plan_of_a_measure_counts_its_hours_once(build_plan: BuildPlan) -> None:
    """A measure over time is stored already multiplied by its weighting, so a sum leaves
    it as it is."""
    found = build_plan("sum(supply(Generator))")

    assert isinstance(found, AggregatePlan)
    assert found.hours == 1


def test_a_plan_records_each_division_it_makes(build_plan: BuildPlan) -> None:
    found = build_plan("sum(Generator.p / Generator.efficiency)")

    assert isinstance(found, AggregatePlan)
    assert len(found.divisors) == 1
    assert found.divisors[0].conditions == ()


def test_a_division_inside_a_where_records_the_condition_around_it(
    build_plan: BuildPlan,
) -> None:
    found = build_plan("sum(where(Generator.efficiency > 0, Generator.p / Generator.efficiency))")

    assert isinstance(found, AggregatePlan)
    assert len(found.divisors[0].conditions) == 1


@pytest.mark.parametrize(
    ("text", "has_components"),
    [
        pytest.param("mean(Generator.p, over=time)", True, id="over-time"),
        pytest.param("sum(Generator.p, over=components)", False, id="over-components"),
    ],
)
def test_a_reduction_naming_an_axis_is_planned_as_a_value(
    text: str, has_components: bool, build_plan: BuildPlan
) -> None:
    """A mean over time leaves one number for each component and a sum over the components
    one for each timestep, so the plan states no reduction and the caller reduces what is
    left."""
    found = build_plan(text)

    assert isinstance(found, AggregatePlan)
    assert found.reduction is None
    assert found.has_components is has_components
