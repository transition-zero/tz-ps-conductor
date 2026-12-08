"""The readable contract: each formula answered both ways on one version, and the two
answers compared. A reviewer reads this table to see what the statement promises."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_models import DivisionByZeroError

FORMULAS = [
    "sum(Generator.p)",
    "mean(Generator.p)",
    "max(Generator.p)",
    "min(Generator.p)",
    "sum(Generator.p * Generator.p_max_pu)",
    "sum(Generator.p * 2 - 1)",
    "sum(-Generator.p)",
    "sum(abs(Generator.p - 10))",
    "sum(Generator.p_nom)",
    "mean(Generator.p_nom)",
    "max(Generator.efficiency)",
    "min(Generator.efficiency)",
    "sum(Generator.marginal_cost)",
    "sum(Generator.carrier.co2_emissions)",
    "sum(supply(Generator))",
    "mean(supply(Generator))",
    "max(supply(Generator))",
    "sum(optimal_capacity(Generator))",
    "mean(optimal_capacity(Generator))",
    "sum(supply(Generator) * Generator.marginal_cost)",
    "sum(supply(Generator[carrier = 'wind']))",
    "sum(Generator.p / Generator.efficiency)",
    "sum(where(Generator.efficiency > 0, Generator.p))",
    "sum(where(Generator.p > 5, Generator.p))",
    "mean(where(Generator.p > 5, Generator.p))",
    "max(where(Generator.p > 100, Generator.p))",
    "min(where(Generator.p > 100, Generator.p))",
    "sum(where(Generator.p > 100, Generator.p))",
    "sum(where(Generator.efficiency > 0 and Generator.marginal_cost > 0, Generator.p))",
    "sum(where(Generator.efficiency > 0 or Generator.marginal_cost > 0, Generator.p))",
    "sum(where(not Generator.efficiency > 0.5, Generator.p))",
    "sum(where(Generator.efficiency > 0, Generator.p / Generator.efficiency))",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency))",
    "sum(Generator.p_max_pu)",
    "mean(Generator.p * Generator.p_max_pu)",
    "sum(Generator[carrier = 'wind'].p * Generator.carrier.co2_emissions)",
    "sum(supply(Generator[carrier = 'wind']) * Generator.marginal_cost)",
    "sum(Generator.marginal_cost / where(Generator.marginal_cost > 0, Generator.marginal_cost))",
    "sum(where(where(Generator.efficiency > 0, Generator.p_nom) > 0, "
    "Generator.p_nom / Generator.efficiency))",
    "sum(where(Generator.p / Generator.efficiency > 0, Generator.p_nom))",
    "sum(where(abs(Generator.p / Generator.efficiency) > 0, Generator.p_nom))",
    "sum(where(Generator.p_nom - Generator.p_nom > 0, Generator.p))",
    "sum(where(Generator.p_nom - Generator.p_nom == 0, Generator.p))",
    "sum(where(Generator.p_nom - Generator.p_nom != 0, Generator.p))",
    "min(Generator.p_nom - Generator.p_nom)",
    "max(Generator.p_nom - Generator.p_nom)",
    "mean(Generator.p > 5)",
    "mean(not Generator.p > 5)",
    "mean(Generator.p > 5 and Generator.efficiency > 0)",
    "mean(Generator.p > 5 or Generator.marginal_cost > 0)",
    "mean(Generator.p_nom > 0)",
    "mean(supply(Generator) > 1)",
    "mean(opex(Generator) > 0)",
    "mean(where(opex(Generator) > 0, Generator.p))",
    "mean(abs(where(opex(Generator) > 0, Generator.p)))",
    "sum(Generator.p / (0.9279221811391891 - 0.9279221811391892))",
    "sum(Generator.p * 0.9279221811391891)",
    "mean(Generator.p_max_pu > 0.9279221811391891)",
    "mean(where(opex(Generator) > 0, Generator.p) * 2)",
    "sum(Generator[carrier = 'nuclear'].p_nom + 1)",
    "sum(where(1 > 2, 1 / 0) + Generator.p_nom)",
    "max(where(1 > 2, 1 / 0) + Generator.p)",
    "sum(Generator.p + where(1 < 0, 1 / 0))",
    "mean(revenue(Generator))",
    "sum(revenue(Generator))",
    "mean(Bus.marginal_price)",
    "sum(Bus.marginal_price)",
    "mean(supply(Generator) + revenue(Generator))",
    "mean(revenue(Generator) + supply(Generator))",
    "mean(where(Generator.efficiency > 0, revenue(Generator)))",
    "sum(where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency "
    "* Generator.carrier.co2_emissions))",
    "sum(Generator.p / objective())",
    "mean(supply(Generator) / objective())",
    "sum(Generator.p * total_timestep_weight())",
    "mean(Generator.p / total_timestep_weight())",
    "sum(where(objective() > 100, Generator.p))",
    "max(Generator.p_nom * total_timestep_weight())",
]
"""The last one is the run summary's CO₂ figure, which is why this epic exists.

The five that read `Generator.p_nom - Generator.p_nom` make a NaN, because g3's capacity
is an infinity. numpy answers false for every comparison that reads a NaN, and true for
`not equal`, where DuckDB holds a NaN above every number and two NaNs equal; and numpy's
`min` answers the NaN where DuckDB's own skips it.

Six are a share of hours, which is a mean of a condition: it counts 1 where the condition
holds and 0 where it does not, over the cells every value it reads holds. No other
reduction takes a condition, because the language itself refuses one there.

Three divide two numbers under a condition that reads no component. The condition holds
for no cell, so neither path refuses them.

Seven read money or a bus price, which reduce over time by the objective weighting and
not by the one that counts energy. Only a mean divides by a weighting, and a value that
reads money keeps money's weighting however the two are added, so each order is here.

Four more hold a rule that is easy to get wrong. ``sum(Generator.p_max_pu)`` reads one
component that stores no series and one that stores a series of nothing but gaps. The two
with a filter read components that another part of the same formula does not. The two with
a ``where`` inside a division read a divisor that the condition leaves out, so neither path
refuses them.
"""

SHARED_NUMBER_FORMULAS = [
    "sum(Generator.p_max_pu * Generator.capital_cost)",
    "mean(Generator.capital_cost / Generator.p_max_pu)",
]
"""``capital_cost`` holds the number each component of ``p_max_pu`` falls back to, so the
two reads hold the same numbers over the same components. The plan must keep them apart:
a fallback is read inside the rows of the value it stands in for, where a value read on
its own is read beside them."""


@pytest.mark.parametrize("text", SHARED_NUMBER_FORMULAS)
def test_a_value_holding_a_fallback_s_numbers_is_read_beside_it(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


REFUSED_BY_BOTH = [
    "sum(supply(Generator) / Generator.efficiency)",
    "mean(supply(Generator) / Generator.efficiency)",
    "max(supply(Generator) / Generator.efficiency)",
    "sum(Generator[name in ('g0', 'g2')].p + Generator.marginal_cost / Generator.efficiency)",
    "sum(Generator[name in ('g2', 'g3')].p_nom_opt + Generator.marginal_cost "
    "/ Generator.efficiency)",
    "sum(where(Generator.p_nom / Generator.efficiency > 0, Generator.p_nom))",
    "sum(Generator[carrier = 'nuclear'].p_nom + 1 / 0)",
    "sum(supply(Generator) / supply(Generator['g0']))",
    "sum(Generator.p / Generator.bus.marginal_price)",
]
"""A zero divisor in a cell both sides hold. ``Generator.p / Generator.efficiency`` is not
one of these: the generator whose efficiency is zero holds no dispatch, so neither path
takes that cell and both answer a number.

The last three hold a filter that keeps g1 out of the formula's own cells. A division
reads only its own two sides, so g1's zero efficiency still refuses the whole formula. The
last one of all divides two numbers, which reads no component at all, so a filter that
matches nothing does not keep it from being read.
"""


@pytest.mark.parametrize("text", FORMULAS)
def test_the_statement_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


TWO_TYPE_FORMULAS = [
    "sum(Generator.p + Link.p)",
    "sum(Generator.p * Link.p)",
    "mean(Link.p - Generator.p)",
    "max(Generator.p_nom + Link.p_nom)",
    "min(Link.p / Generator.p_nom)",
    "sum(where(Link.p > 2, Generator.p))",
    "sum(where(Generator.p > 2, Link.p))",
    "sum(supply(Generator) * Link.p)",
]
"""A formula over two component types. The engine pairs a generator with a link of one
name and reads every other row of both as no cell, so only the one shared name answers,
and each row is named for the first reference written."""


@pytest.mark.parametrize("text", TWO_TYPE_FORMULAS)
def test_a_formula_over_two_component_types_pairs_its_rows_by_name(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


BUILT_IN_FORMULAS = [
    "sum(curtailment(Generator))",
    "mean(curtailment(Generator))",
    "max(curtailment(Generator))",
    "min(curtailment(Generator))",
    "sum(curtailment(Generator[carrier = 'wind']))",
    "sum(curtailment(Generator['g0']))",
    "sum(curtailment(Generator) * Generator.marginal_cost)",
    "mean(curtailment(Generator) > 0)",
    "sum(where(Generator.p > 5, curtailment(Generator)))",
    "sum(curtailment(Generator) + supply(Generator))",
]
"""``curtailment`` is a built-in PyPSA declares as a formula over other values, and the
plan reads that formula. It is an energy, so each timestep's value counts the hours that
timestep stands for, which the engine applies as well."""


@pytest.mark.parametrize("text", BUILT_IN_FORMULAS)
def test_a_built_in_answers_from_its_own_formula(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


EITHER_WAY_FORMULAS = [
    "sum(where(Generator.p > 5, Generator.p, 0))",
    "mean(where(Generator.p > 5, Generator.p, 0))",
    "max(where(Generator.p > 5, Generator.p, -Generator.p))",
    "min(where(Generator.p > 5, Generator.p, -Generator.p))",
    "sum(where(Generator.p > 5, Generator.p * 2, Generator.p))",
    "sum(where(Generator.p_nom > 60, Generator.p_nom, 0))",
    "sum(where(Generator.efficiency > 0, Generator.p_nom / Generator.efficiency, Generator.p_nom))",
    "mean(where(Generator.p > 5, 1, 0))",
    "sum(where(Generator.p > 5, Generator.p, 0) + Generator.p_nom)",
    "sum(where(supply(Generator) > 1, supply(Generator), 0))",
    "sum(where(Generator.bus.marginal_price > 40, Generator.bus.marginal_price, 0))",
    "sum(where(1 > 2, 1, 2) + Generator.p_nom)",
]
"""A ``where`` with its own otherwise value answers every cell the condition holds a value
for, one branch or the other, so it leaves no cell out.

The seventh divides by a number the condition keeps away from zero, and the division is
read only where the condition holds, so neither path refuses it.
"""


@pytest.mark.parametrize("text", EITHER_WAY_FORMULAS)
def test_a_where_with_an_otherwise_value_answers_every_cell(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


STEPPED_FORMULAS = [
    "sum(Generator.bus.marginal_price)",
    "mean(Generator.bus.marginal_price)",
    "max(Generator.bus.marginal_price)",
    "min(Generator.bus.marginal_price)",
    "sum(Generator.p * Generator.bus.marginal_price)",
    "mean(Generator.bus.marginal_price > 40)",
    "sum(where(Generator.bus.marginal_price > 40, Generator.p))",
    "sum(Generator['g0'].bus.marginal_price)",
    "sum(Generator.carrier.co2_emissions * Generator.bus.marginal_price)",
]
"""A step through a reference to a value that varies over time. Every generator steps to
the one bus, so the statement reads the bus's own series once and maps it onto the
generators, rather than reading a row for every pair.

``sum(Generator.p / Generator.bus.marginal_price)`` divides by a price that is zero at the
third timestep, so both paths refuse it; it sits in ``REFUSED_BY_BOTH`` instead.
"""


@pytest.mark.parametrize("text", STEPPED_FORMULAS)
def test_a_step_to_a_value_over_time_reads_the_target_series(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


ONE_NAME_FORMULAS = [
    "sum(Generator['g0'].p)",
    "mean(Generator['g0'].p)",
    "max(Generator['g0'].p)",
    "min(Generator['g0'].p)",
    "sum(Generator['g0'].p_nom)",
    "sum(Generator['g1'].p)",
    "sum(Generator['nowhere'].p)",
    "sum(Generator['nowhere'].p_nom)",
    "sum(Generator.p / Generator['g0'].p_nom)",
    "sum(Generator.p_nom * Generator['g0'].p)",
    "mean(Generator.p > Generator['g0'].p)",
    "sum(where(Generator['g0'].p > 5, Generator.p))",
    "sum(supply(Generator['g0']))",
    "sum(supply(Generator) / optimal_capacity(Generator['g0']))",
    "sum(optimal_capacity(Generator['g2']))",
    "sum(Generator['g0'].p / Generator['g1'].p_nom)",
    "sum(Generator['g3'].p_nom)",
    "sum(Generator.p * Bus['south'].marginal_price)",
    "sum(Generator.p + Link['line'].p_nom)",
]
"""A reference naming one component drops the component dimension, so every component of
the answer reads the same value.

The last two name a component of another type, so a named reference is read the same way
whichever type holds it.

``g1`` holds no ``p`` series at all, and ``nowhere`` is no component, so both answer a gap
at every timestep. ``g3``'s solved capacity is an infinity, which crosses the statement
whole. The pair before the last two reads two named components and no component axis at
all, so the
answer is one row of one value for each timestep.
"""


@pytest.mark.parametrize("text", ONE_NAME_FORMULAS)
def test_a_reference_naming_one_component_answers_without_that_component(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


NO_SELECTION_FORMULAS = [
    "sum(supply())",
    "mean(supply())",
    "max(supply())",
    "sum(optimal_capacity())",
    "mean(supply() * 2)",
    "sum(supply() * Generator.marginal_cost)",
    "sum(where(Generator.efficiency > 0, supply()))",
    "sum(supply() / optimal_capacity())",
]
"""A measure with no selection reads every component the version holds it for, which is
fewer components than the type holds: ``supply`` has no row for g3, and
``optimal_capacity`` none for g3 either."""


@pytest.mark.parametrize("text", NO_SELECTION_FORMULAS)
def test_a_measure_with_no_selection_reads_every_component_that_holds_it(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


RUN_LEVEL_FORMULAS = [
    "sum(Generator.p / objective())",
    "mean(Generator.p * objective())",
    "max(Generator.p + objective())",
    "sum(where(objective() > 100, Generator.p))",
    "sum(Generator.p / (objective() - objective()))",
    "mean(where(objective() > 0 or 1 > 0, 7, 3))",
    "mean(where(1 > 0 and objective() > 0, 7, 3))",
    "mean(where(Generator.p_nom - Generator.p_nom != objective(), 7, 3))",
    "mean(where(Generator.p_nom - Generator.p_nom > objective(), 7, 3))",
]
"""A version that holds no objective answers each of these with no cell held, so a sum
answers 0 and every other reduction answers nothing. The fifth divides by a number the
version does not hold, which neither path refuses, because no cell is taken. In the last
four, a condition that reads the missing objective is a gap whatever its other side
answers, a NaN included."""


@pytest.mark.parametrize("text", RUN_LEVEL_FORMULAS)
def test_a_version_with_no_objective_holds_no_cell(
    text: str, validate_same_answer_without_an_objective: Callable[[str], None]
) -> None:
    validate_same_answer_without_an_objective(text)


FILTERED_FORMULAS = [
    "sum(Generator[carrier = 'nuclear'].p / Generator.marginal_cost)",
    "sum(Generator[carrier = 'nuclear'].p / Generator.efficiency)",
    "mean(Generator[carrier = 'nuclear'].p / Generator.marginal_cost)",
]
"""A query filter can leave one side of a division matching no component. The two sides
then line up on nothing, so neither path reads the zero that g2 holds in marginal_cost and
g1 holds in efficiency, and the formula answers without refusing."""


@pytest.mark.parametrize("text", FILTERED_FORMULAS)
def test_a_division_over_no_shared_component_refuses_on_neither_path(
    text: str, validate_same_answer_under_a_filter: Callable[[str], None]
) -> None:
    validate_same_answer_under_a_filter(text)


WEIGHTED_BY_NAME = [
    "mean(where(revenue(Generator) > 1, Generator.p))",
    "mean(where(Generator.p > 1, revenue(Generator)))",
    "mean(Generator.p)",
    "mean(revenue(Generator))",
]
"""Formulas a framework that names no weighting for energy answers. A value over time
carries a weighting even where it counts 1 at every timestep, so a ``where`` must not hand
it the condition's."""


@pytest.mark.parametrize("text", WEIGHTED_BY_NAME)
def test_a_value_over_time_keeps_its_own_weighting(
    text: str, validate_same_answer_without_an_energy_weighting: Callable[[str], None]
) -> None:
    validate_same_answer_without_an_energy_weighting(text)


@pytest.mark.parametrize(
    "text",
    [
        "mean(revenue(Generator))",
        "mean(Generator.p_max_pu)",
        "mean(Generator.p_max_pu * supply(Generator))",
        "mean(supply(Generator) * Generator.p_max_pu)",
        "mean(Generator.p_max_pu > 0.5)",
        "mean(where(Generator.p_max_pu > 0.5, Generator.p))",
    ],
)
def test_a_mean_of_money_reads_the_weighting_the_framework_names(
    text: str, validate_same_answer_of_other_money: Callable[[str], None]
) -> None:
    validate_same_answer_of_other_money(text)


def test_a_mean_over_cells_that_weigh_nothing_holds_nothing(
    validate_same_answer_at_zero_weight: Callable[[str], None],
) -> None:
    """A mean divides by the weight of the cells it counted, so cells that weigh nothing
    answer nothing, not zero."""
    validate_same_answer_at_zero_weight("mean(Generator.p)")


@pytest.mark.parametrize("text", REFUSED_BY_BOTH)
def test_a_zero_divisor_refuses_the_formula_both_ways(
    text: str,
    read_captured_answer: Callable[[str], tuple[float | None, bool]],
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    with pytest.raises(DivisionByZeroError) as captured:
        read_captured_answer(text)

    with pytest.raises(DivisionByZeroError) as found:
        read_statement(text)

    assert (found.value.position, found.value.end) == (
        captured.value.position,
        captured.value.end,
    )


INNER_REDUCTION_FORMULAS = [
    "sum(sum(Generator.p, over=time))",
    "sum(sum(Generator.p, over=components))",
    "sum(sum(Generator.p))",
    "mean(mean(Generator.p_max_pu, over=time))",
    "mean(count(Generator.p > 0, over=time))",
    "sum(max(Generator.p, over=time))",
    "sum(min(Generator.p_max_pu, over=components))",
    "sum(Generator.p / sum(Generator.p, over=time))",
    "sum(Generator.p - mean(Generator.p, over=components))",
    "sum(sum(supply(Generator), over=time) / optimal_capacity(Generator))",
    "sum(where(Generator.p > 1, sum(Generator.p, over=time)))",
    "sum(sum(where(Generator.p > 1, Generator.p), over=time))",
]
"""A reduction written inside the formula reads cells of its own. ``over=time`` leaves one
value per component, ``over=components`` one per timestep, and neither one value for the
whole version."""

NO_COMPONENT_FORMULAS = [
    "mean(0.5)",
    "sum(2)",
    "max(2 * 3)",
    "sum(objective())",
    "mean(objective() / 2)",
    "sum(total_timestep_weight())",
    "mean(where(1 > 2, 1))",
    "sum(where(1 < 2, 3, 4))",
]
"""A formula that reads no component answers one anonymous row, as a formula of constants
does."""


@pytest.mark.parametrize("text", NO_COMPONENT_FORMULAS)
def test_a_formula_that_reads_no_component_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


ONCE_CHARGED_FORMULAS = [
    "mean(opex(Generator))",
    "mean(opex(Generator) / 2)",
    "mean(opex(Generator) * 2)",
    "mean(-opex(Generator))",
    "mean(opex(Generator) + Generator.marginal_cost)",
    "mean(opex(Generator) - opex(Generator))",
    "mean(abs(opex(Generator)))",
    "mean(where(Generator.p > 0, opex(Generator)))",
    "mean(abs(where(Generator.p > 0, opex(Generator))) * 2)",
    "mean(opex(Generator[carrier = 'gas']))",
    "sum(mean(opex(Generator), over=time))",
    "mean(opex())",
    "mean(opex() * 2)",
    "mean(opex() - opex())",
    "mean(where(Generator.p > 0, opex()))",
    "mean(opex(Generator['g0']))",
    "mean(opex(Generator['g1']))",
    "mean(opex(Link['g0']))",
    "mean(opex(Generator['nothing']))",
    "mean(opex(Generator['g0']) * 2)",
    "mean(opex(Generator['g0']) + Generator.marginal_cost)",
    "mean(max(opex(Generator), over=time))",
    "mean(min(opex(Generator), over=time))",
    "mean(sum(opex(Generator), over=time))",
    "mean(max(opex(Generator), over=components))",
    "sum(max(opex(Generator), over=time))",
    "mean(sum(opex(Generator), over=components))",
    "mean(mean(opex(Generator), over=components))",
    "sum(mean(opex(Generator), over=components))",
    "max(sum(opex(Generator), over=components))",
]
"""``opex`` charges each start-up and each shut-down once, whatever its timestep stands
for, so a mean of it divides that part by the number of cells and the rest by the
weighting. With no selection it reads each type that holds it, and a type that declares no
start-up charges 0: the fixture's Link holds an ``opex`` and declares none."""


@pytest.mark.parametrize("text", ONCE_CHARGED_FORMULAS)
def test_a_mean_of_a_once_charged_cost_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


BRANCH_ONLY_FORMULAS = [
    "sum(where(Generator.p > 0, Generator.p, Generator.p_nom))",
    "mean(where(Generator.p > 0, Generator.p, Generator.p_nom))",
    "min(where(Generator.p_nom > 0, Generator.p, Generator.p_max_pu))",
    "sum(where(Generator.p_max_pu > 0.5, Generator.p, Generator.p_nom))",
    "mean(where(Generator.p > 0, Generator.p_max_pu, Generator.efficiency))",
    "sum(where(Generator.p > 0, supply(Generator), opex(Generator)))",
    "sum(where(Generator.p > 0, Generator.p, where(Generator.p_max_pu > 0.5, Generator.p_nom)))",
    "sum(where(Generator.p > 0, Generator.p, where(Generator.p_nom > 0, 1)))",
    "sum(where(Generator.p > 0, Generator.p * 2, Generator.p_nom + 1))",
    "sum(where(Generator.p > 0, Generator.p, Generator['g0'].p_nom))",
    "mean(where(Generator.p > 0, Generator.p, Generator.p_nom) / 2)",
    "sum(abs(where(Generator.p > 0, Generator.p, Generator.p_nom)))",
    "sum(where(Generator.p > 0, Generator.p, 0) + where(Generator.p_nom > 0, Generator.p_nom, 0))",
    "sum(where(Generator.p_nom > 0, Generator.p, Generator.p_max_pu))",
    "mean(where(Generator.p_nom > 0, Generator.p, Generator.p_max_pu))",
    "mean(where(Generator.p_nom > 0, Generator.p_max_pu, Generator.p))",
    "mean(where(Generator.p_nom > 0, Generator.p, Generator.p_max_pu) * 2)",
    "sum(Generator.p_nom + where(Generator.p > 0, Generator.p, Generator.p_nom))",
    "mean(Generator.p + where(Generator.p_nom > 0, Generator.p_max_pu, Generator.p))",
    "mean(Generator.p_nom * where(Generator.p > 0, Generator.p_max_pu, Generator.p_nom))",
    "min(Generator.p + where(Generator.p_nom > 0, Generator.p_max_pu, Generator.p))",
    "sum(where(Generator.p > 0, curtailment(Generator), Generator.p_nom))",
    "mean(where(Generator.p > 0, curtailment(Generator), Generator.p_nom))",
    "sum(where(Generator.p > 0, Generator.p_nom, curtailment(Generator)))",
    "max(where(Generator.p > 0, curtailment(Generator), 0))",
    "sum(where(Generator.p > 0, supply(Generator['g2']), Generator.p_nom))",
    "mean(where(Generator.p > 0, supply(Generator['g2']), Generator.p_nom))",
    "sum(where(Generator.p > 0, Generator.p_nom, supply(Generator['g2'])))",
    "sum(where(Generator.p > 0, sum(Generator.p, over=components), Generator.p_nom))",
    "sum(where(Generator.p > 0, max(Generator.p, over=components), Generator.p_nom))",
    "mean(where(Generator.p > 0, sum(Generator.p, over=components), Generator.p_nom))",
    "sum(where(Generator.p > 0, Generator.p_nom, sum(Generator.p, over=components)))",
    "sum(where(Generator.p > 0, mean(Generator.p, over=time), Generator.p_nom))",
    "sum(where(Generator.p > 0, Generator.p_nom, mean(Generator.p, over=time)))",
    "sum(where(Generator.p > 0, sum(Generator.p), Generator.p_nom))",
    "mean(where(Generator.p > 0, sum(Generator.p), Generator.p_nom))",
]
"""Each branch of the ``where`` reads a value the other does not. The cell stands wherever
the branch the condition picks holds its own value, so a gap in the branch the condition
does not pick takes nothing away.

Several read ``Generator.p_nom``, which only two components hold, and pick a branch that
g1 has no value for. The cell is then a gap, and a mean must neither count it nor weigh
it. Four of them also read outside the ``where`` the value one branch reads, so the cell
is a gap wherever the formula around the ``where`` needs that value and finds none.

The last seven read in one branch a value every component shares: ``curtailment`` counts
the hours of its timestep, and a measure of one named component answers one number for
each timestep. g2 holds no supply at the third timestep, so that timestep must keep its
cell for every other component."""


@pytest.mark.parametrize("text", BRANCH_ONLY_FORMULAS)
def test_a_where_whose_branches_read_apart_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


SEVERAL_TYPE_FORMULAS = [
    "min(supply())",
    "sum(supply() * 2)",
    "max(supply() / 2)",
    "sum(where(supply() > 1, supply()))",
    "sum(where(supply() > 1, supply(), 0))",
    "sum(opex())",
    "sum(supply() * Generator.p_nom)",
    "sum(supply() * Generator.efficiency)",
    "mean(supply() / Generator.p_nom_opt)",
    "sum(where(Generator.p_nom > 0, supply(), 0))",
    "sum(abs(supply()))",
]
"""A measure with no selection reads every type that holds it. One link carries a
generator's name, so the two rows stay apart only where the type travels with the name."""


@pytest.mark.parametrize("text", SEVERAL_TYPE_FORMULAS)
def test_a_measure_of_several_types_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


MIXED_KEY_FORMULAS = [
    "sum(supply() + Generator.p_nom - Link.p_nom)",
    "mean(supply() + Generator.p_nom - Link.p_nom)",
    "max(supply() + Generator.p_nom - Link.p_nom)",
    "sum(Generator.p_nom - Link.p_nom + supply())",
    "sum(supply() * Generator.p_nom / Link.p_nom)",
    "sum(opex() + Generator.p_nom - Link.p_nom)",
    "sum(supply() - Link.p_nom)",
    "sum(Generator.p_nom - Link.p_nom)",
    "sum(where(supply() > 0, Generator.p_nom - Link.p_nom))",
    "sum(where(Generator.p_nom > 0, supply() - Link.p_nom))",
    "sum(Link.p + (sum(supply(), over=time) + Generator.marginal_cost))",
    "max(Link.p + (sum(supply(), over=time) + Generator.marginal_cost))",
    "min(Link.p + (sum(supply(), over=time) + Generator.marginal_cost))",
]
"""The engine reads each operation's key from its two sides alone, so one formula can pair
by the type and the name together and then by the name alone. ``supply()`` holds two types
and pairs by both, which leaves generators; the generators then pair with the links by
name. A reduction over time keeps the generator ``g0``'s supply, 54, not the link
``g0``'s, 26."""


@pytest.mark.parametrize("text", MIXED_KEY_FORMULAS)
def test_a_formula_that_pairs_both_ways_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


NESTED_WHERE_FORMULAS = [
    "sum(where(Generator.p > 0, where(Generator.p_nom > 0, Generator.p)))",
    "sum(where(Generator.p > 0, where(Generator.p_nom > 0, Generator.p) * 2))",
    "sum(where(Generator.p > 0, abs(where(Generator.p_nom > 0, Generator.p))))",
    "mean(where(Generator.p > 0, where(Generator.p_nom > 0, Generator.p)))",
    "max(where(Generator.p > 0, where(Generator.p_nom > 0, Generator.p)))",
    "sum(where(Generator.p > 0, where(Generator.efficiency > 0, Generator.p), "
    "where(Generator.efficiency > 0, Generator.p) * 2))",
    "sum(where(Generator.p > 0, Generator.p + where(Generator.p_nom > 0, Generator.p)))",
]
"""A ``where`` with no otherwise value, written inside the value of another one, takes its
cell away from the branch around it alone."""


@pytest.mark.parametrize("text", NESTED_WHERE_FORMULAS)
def test_a_where_inside_a_where_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


GENERIC_BUILT_IN_FORMULAS = [
    "sum(capacity_factor(Generator))",
    "mean(capacity_factor(Generator))",
    "max(capacity_factor(Generator))",
    "min(capacity_factor(Generator))",
    "sum(market_value(Generator))",
    "mean(market_value(Generator))",
    "sum(capacity_factor(Generator[carrier = 'wind']))",
    "sum(market_value(Generator[carrier = 'wind']))",
    "sum(capacity_factor(Generator['g0']))",
    "sum(capacity_factor(Generator) * Generator.p_nom)",
    "mean(capacity_factor(Generator) > 0.5)",
    "sum(where(capacity_factor(Generator) > 0.5, capacity_factor(Generator)))",
    "sum(capacity_factor())",
    "sum(market_value())",
]
"""``capacity_factor`` and ``market_value`` are worked out by the core, not from their own
formula: a zero divisor and a component that holds no number of a measure are both gaps."""


@pytest.mark.parametrize("text", GENERIC_BUILT_IN_FORMULAS)
def test_a_generic_built_in_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


@pytest.mark.parametrize("text", INNER_REDUCTION_FORMULAS)
def test_a_reduction_inside_a_formula_answers_what_the_engine_answered(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


STATIC_REDUCTION_PAIRS = [
    ("sum(sum(Generator.efficiency, over=components))", "sum(sum(Generator.efficiency))"),
    ("mean(mean(Generator.capital_cost, over=components))", "mean(mean(Generator.capital_cost))"),
    (
        "sum(count(Generator.efficiency > 0, over=components))",
        "sum(count(Generator.efficiency > 0))",
    ),
    (
        "sum(max(optimal_capacity(Generator), over=components))",
        "sum(max(optimal_capacity(Generator)))",
    ),
    (
        "mean(sum(optimal_capacity(Generator), over=components))",
        "mean(sum(optimal_capacity(Generator)))",
    ),
    (
        "sum(Generator.p / max(optimal_capacity(Generator), over=components))",
        "sum(Generator.p / max(optimal_capacity(Generator)))",
    ),
    (
        "sum(Generator.p - min(Generator.efficiency, over=components))",
        "sum(Generator.p - min(Generator.efficiency))",
    ),
    (
        "sum(Generator.efficiency - mean(Generator.efficiency, over=components))",
        "sum(Generator.efficiency - mean(Generator.efficiency))",
    ),
]
"""Each pair reduces a value the version holds no time axis for: a static attribute, or a
measure a run wrote one number of. ``over=components`` has no time axis to leave there, so
it answers one number for the whole version, which is what the same reduction with no
``over`` answers. Neither side is captured, because the pair is the contract: both answer
the same number, and the engine answered that number under either spelling."""


@pytest.mark.parametrize(("reduced", "plain"), STATIC_REDUCTION_PAIRS)
def test_a_reduction_over_the_components_of_a_static_value_answers_one_number(
    reduced: str,
    plain: str,
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    # Act
    answer, is_held = read_statement(reduced)
    expected, expected_held = read_statement(plain)

    # Assert
    assert is_held and expected_held, "each formula of a pair answers a number"
    assert answer == pytest.approx(expected)


SCOPED_FORMULAS = [
    "sum(sum(Generator['g0'].p, over=time))",
    "sum(where(1 > 2, objective(), 7))",
    "mean(where(1 > 0, where(Generator['g1'].p_max_pu > 0, 1, 2), 3))",
    "mean(where(1 > 2, Generator['missing'].p_max_pu, Generator['g2'].p_max_pu))",
    "sum(where(Generator.p > 100, sum(1 / Generator.p, over=time), 0))",
]
"""Each part of a formula keeps to its own cells.

- A sum over time of one named series has no component axis left, so it is one number: 85.
- A branch that is not taken cannot take a gap from a missing objective to the other.
- A condition that is a gap at every timestep leaves a gap, and never takes ``else``.
- A branch that is not taken cannot take a gap from a component that does not exist to the
  other: 0.75, as ``mean(Generator['g2'].p_max_pu)`` answers.
- A division inside a reduction refuses only where a branch selects that reduction, and
  here no timestep selects it.
"""


@pytest.mark.parametrize("text", SCOPED_FORMULAS)
def test_each_part_of_a_formula_keeps_to_its_own_cells(
    text: str, validate_same_answer: Callable[[str], None]
) -> None:
    validate_same_answer(text)


SCOPED_REFUSALS = [
    "sum(1 / where(1 > 0, 0, where(1 < 0, 1)))",
    "sum(where(Generator.p > 0, sum(1 / Generator.p, over=time), 0))",
    "sum(where(Link.p > 0, sum(1 / Generator.p, over=time), 0))",
    "sum(where(Link.p_nom > 0, sum(1 / Generator.p, over=time), 0))",
    "sum(where(Link.p > 0, sum(1 / Generator.p, over=time), supply()))",
    "mean(where(Link.p > 0, sum(1 / Generator.p, over=time), supply()))",
    "sum(1 / min(Generator.p, over=time) + Generator[name in ('g1', 'g3')].p_nom)",
    "sum(where(Generator[carrier = 'gas'].p > 0, "
    "sum(1 / Generator[carrier = 'wind'].p, over=components), 0))",
    "mean(where(Generator.marginal_cost == 10, "
    "sum(sum(1 / Generator.p, over=time), over=components), 0))",
]
"""A division refuses from its own cells, at the operator that divides.

- A branch condition inside the divisor applies only where that branch answers, so the
  taken branch's 0 refuses.
- A branch selects the sum over time for g0 at the second timestep, and that sum divides
  by g0's ``p`` of 0 at the third.
- A link's branch selects that same sum, because the engine pairs the link named g0 with
  the generator named g0, over time and with a number the link holds alike.
- A link's branch still selects that sum where the other branch reads both types, so the
  formula lines up on no component: a branch is judged on its own condition's cells.
- A filter outside the division does not hide g0's minimum of 0.
- The branch reads the gas generator and selects the sum over the wind generators at
  timestep 0, where g2's ``p`` of 0 divides. The two sides share no component.
- The branch selects g3 alone, but the two reductions inside it remove both axes, so the
  one number it selects reads g0's ``p`` of 0 at timestep 2.
"""


@pytest.mark.parametrize("text", SCOPED_REFUSALS)
def test_a_division_refuses_from_its_own_cells(
    text: str,
    read_captured_answer: Callable[[str], tuple[float | None, bool]],
    read_statement: Callable[[str], tuple[float | None, bool]],
) -> None:
    with pytest.raises(DivisionByZeroError) as captured:
        read_captured_answer(text)

    with pytest.raises(DivisionByZeroError) as found:
        read_statement(text)

    assert (found.value.position, found.value.end) == (
        captured.value.position,
        captured.value.end,
    )


def test_a_missing_objective_in_a_branch_not_taken_leaves_the_other_branch(
    validate_same_answer_without_an_objective: Callable[[str], None],
) -> None:
    validate_same_answer_without_an_objective("sum(where(1 > 2, objective(), 7))")


@pytest.mark.parametrize(
    "text",
    [
        "mean(Generator['g0'].p)",
        "mean(where(revenue(Generator['g0']) > 1, Generator['g0'].p, Generator['g0'].p))",
    ],
)
def test_two_branches_over_time_keep_their_own_weighting(
    text: str, validate_same_answer_without_an_energy_weighting: Callable[[str], None]
) -> None:
    """Both branches read the same power series, so both formulas answer 11.25, its plain
    mean. The condition reads money, and its weighting must not reach the branches."""
    validate_same_answer_without_an_energy_weighting(text)


CURTAILED_LINK_FORMULAS = [
    "sum(where(curtailment() < 0, curtailment()))",
    "sum(where(curtailment(Generator) < 0, curtailment(Generator)))",
    "min(curtailment())",
    "sum(Link.p_nom_opt + curtailment())",
    "sum(Link.p_nom_opt + (curtailment() + Generator.p_nom_opt))",
    "sum(Generator.p_nom_opt + (Link.p_nom_opt + curtailment()))",
    "min(Link.p_nom + (curtailment() + Generator.p_nom))",
    "sum(curtailment() + (Link.p_nom_opt + curtailment()))",
]
"""``curtailment`` with no selection stacks the generator rows and the link rows, each
worked out by its own type's formula.

Below zero, g2 curtails -20 at the second timestep. The link g0 curtails ``0.5 * 1.0 - p``
at each timestep, weighted by 1, 2, 1 and 3: -1.5, -5, -3.5 and -13.5, so -23.5 in all.
The generators alone answer -20, and the two types together -43.5. The least cell is
still g2's -20.

An operation pairs the built-in with a value of one type by type and name, so only that
type's rows remain. Once they are one type, an operation further out pairs them by name
alone: in the first of the nested formulas, the link g0 adds its capacity to the generator
g0's curtailment and capacity."""


@pytest.mark.parametrize("text", CURTAILED_LINK_FORMULAS)
def test_a_built_in_of_several_types_stacks_each_type_s_own_rows(
    text: str, validate_same_answer_with_curtailed_links: Callable[[str], None]
) -> None:
    validate_same_answer_with_curtailed_links(text)
