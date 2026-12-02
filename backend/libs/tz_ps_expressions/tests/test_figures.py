from __future__ import annotations

import hashlib
import string
from dataclasses import replace

import pytest
from tz_ps_expressions import (
    Call,
    iterate_calls,
    list_framework_figures,
    parse_derived_value,
)
from tz_ps_expressions._functions import list_functions
from tz_ps_models import Figure
from tz_ps_pypsa import FRAMEWORK_NAME as PYPSA
from tz_ps_pypsa import PyPSAFramework
from tz_ps_pypsa.figures import FIGURES

TONNE = "t"

_REDUCTIONS = frozenset(list_functions("collapsing"))


def _list_reductions(expression: str) -> list[Call]:
    return [
        call
        for call in iterate_calls(parse_derived_value(expression))
        if call.function in _REDUCTIONS
    ]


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
def test_a_scalar_figure_s_whole_expression_reduces_both_axes(figure: Figure) -> None:
    """Two ways to miss one number. ``sum(X) * Y`` reduces, then multiplies back up to one
    value for each component. ``sum(X, over=time)`` reduces time alone and leaves the
    components."""
    root = parse_derived_value(figure.expression)

    assert isinstance(root, Call), f"{figure.name} reduces nothing at its root"
    assert root.function in _REDUCTIONS
    assert root.over is None, f"{figure.name} reduces {root.over} alone"


@pytest.mark.parametrize(
    "figure", [held for held in FIGURES if held.is_grouped], ids=lambda figure: figure.name
)
def test_a_grouped_figure_s_expression_reduces_nothing_anywhere(figure: Figure) -> None:
    """A reduction removes the component axis. The query needs that axis to group the
    values, so ``aggregate`` reduces each group instead. One nested anywhere is enough to
    break it: ``abs(sum(X))`` reduces as surely as ``sum(X)``."""
    found = [call.function for call in _list_reductions(figure.expression)]

    assert found == [], f"{figure.name} reduces with {found}"


def test_a_grouped_figure_names_an_aggregate_and_a_scalar_one_does_not() -> None:
    declared = {figure.name: figure.aggregate for figure in FIGURES}

    assert {name: held is not None for name, held in declared.items()} == {
        figure.name: figure.is_grouped for figure in FIGURES
    }


def test_find_figure_answers_the_figure_its_name_holds() -> None:
    assert PyPSAFramework().find_figure("curtailment") is next(
        figure for figure in FIGURES if figure.name == "curtailment"
    )


def test_find_figure_answers_none_for_a_name_no_figure_holds() -> None:
    assert PyPSAFramework().find_figure("objective") is None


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


@pytest.mark.parametrize("figure", FIGURES, ids=lambda figure: figure.name)
def test_the_hash_is_a_sha_256_digest_in_hex_with_no_prefix(figure: Figure) -> None:
    """A stored figure whose hash does not match the registry's reads as absent, so a
    change of digest or of spelling makes every stored figure unreadable."""
    found = figure.hash_expression()

    assert found == hashlib.sha256(figure.expression.encode()).hexdigest()
    assert len(found) == 64
    assert found == found.lower()
    assert all(character in string.hexdigits for character in found)
