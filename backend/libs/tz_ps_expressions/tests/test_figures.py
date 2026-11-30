from __future__ import annotations

from dataclasses import replace

import pytest
from tz_ps_expressions import (
    FIGURES,
    Call,
    Figure,
    find_figure,
    list_framework_figures,
    parse_derived_value,
)
from tz_ps_expressions.measures import PYPSA, TONNE

_REDUCTIONS = frozenset({"sum", "mean", "max", "min"})


def test_each_figure_carries_its_name_unit_kind_and_key() -> None:
    declared = {
        figure.name: (figure.unit, figure.is_result_figure, figure.group_by) for figure in FIGURES
    }

    assert declared == {
        "co2_emissions": (TONNE, True, None),
        "curtailment": ("MWh", True, None),
        "peak_line_loading": ("p.u.", True, None),
        "installed_generator_capacity_by_carrier": ("MW", False, "carrier"),
        "installed_storage_capacity_by_carrier": ("MW", False, "carrier"),
    }


def test_pypsa_provides_every_declared_figure() -> None:
    assert list_framework_figures(PYPSA) == list(FIGURES)


def test_no_two_figures_share_a_name() -> None:
    names = [figure.name for figure in FIGURES]

    assert len(set(names)) == len(names)


@pytest.mark.parametrize("figure", FIGURES, ids=lambda figure: figure.name)
def test_every_figure_s_expression_parses(figure: Figure) -> None:
    assert parse_derived_value(figure.expression) is not None


@pytest.mark.parametrize(
    "figure", [held for held in FIGURES if not held.is_grouped], ids=lambda figure: figure.name
)
def test_a_scalar_figure_s_whole_expression_is_a_reduction(figure: Figure) -> None:
    """The root of the tree, not the first call written in it: ``sum(X) * Y`` leads with a
    reduction and still answers one value for each component."""
    root = parse_derived_value(figure.expression)

    assert isinstance(root, Call), f"{figure.name} reduces nothing at its root"
    assert root.function in _REDUCTIONS


@pytest.mark.parametrize(
    "figure", [held for held in FIGURES if held.is_grouped], ids=lambda figure: figure.name
)
def test_a_grouped_figure_s_expression_reduces_nothing_itself(figure: Figure) -> None:
    """A reduction drops the component axis, and then nothing is left to group by, so a
    grouped figure leaves its reduction to ``aggregate``."""
    root = parse_derived_value(figure.expression)

    assert not (isinstance(root, Call) and root.function in _REDUCTIONS)


def test_a_grouped_figure_names_an_aggregate_and_a_scalar_one_does_not() -> None:
    declared = {figure.name: figure.aggregate for figure in FIGURES}

    assert {name: held is not None for name, held in declared.items()} == {
        figure.name: figure.is_grouped for figure in FIGURES
    }


def test_find_figure_answers_none_for_a_name_no_figure_holds() -> None:
    assert find_figure("objective") is None


def test_a_framework_no_figure_names_gets_none() -> None:
    assert list_framework_figures("calliope") == []


def test_a_framework_is_matched_however_it_is_spelled() -> None:
    assert list_framework_figures(" PyPSA ") == list_framework_figures(PYPSA)


def test_the_hash_moves_with_the_expression() -> None:
    figure = FIGURES[0]

    assert figure.hash_expression() != replace(figure, expression="sum(0)").hash_expression()


def test_the_hash_stays_while_the_expression_stays() -> None:
    figure = FIGURES[0]

    assert figure.hash_expression() == replace(figure, unit="kg").hash_expression()
