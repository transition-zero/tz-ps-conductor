from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import (
    InvalidSolveParamsError,
    SolveOption,
    SolveOptionChoice,
    SolveOptionCondition,
    SolveOptionGroup,
    SolveOptions,
    SolveOptionType,
)


def _choices(*values: str) -> tuple[SolveOptionChoice, ...]:
    return tuple(SolveOptionChoice(value=value) for value in values)


_OPTIONS = SolveOptions(
    options=(
        SolveOption(
            name="solver",
            value_type=SolveOptionType.STRING,
            default="highs",
            description="The solver.",
            allowed_values=_choices("highs", "gurobi"),
        ),
        SolveOption(
            name="method",
            value_type=SolveOptionType.STRING,
            description="The HiGHS method.",
            allowed_values=_choices("simplex", "ipm"),
            applies_when=(SolveOptionCondition(option="solver", values=("highs",)),),
        ),
        SolveOption(
            name="threads",
            value_type=SolveOptionType.INTEGER,
            description="Threads.",
            minimum=1,
        ),
        SolveOption(
            name="time_limit",
            value_type=SolveOptionType.NUMBER,
            description="Seconds.",
            minimum=0,
        ),
        SolveOption(
            name="crossover",
            value_type=SolveOptionType.BOOLEAN,
            description="Crossover.",
        ),
        SolveOption(
            name="solver_options",
            value_type=SolveOptionType.MAPPING,
            description="Raw options.",
            allowed_keys=("presolve", "parallel"),
            applies_when=(SolveOptionCondition(option="solver", values=("highs",)),),
        ),
    )
)


def _refused_locations(params: dict[str, Any]) -> list[str]:
    with pytest.raises(InvalidSolveParamsError) as refused:
        _OPTIONS.validate_params(params)
    return [failure.param for failure in refused.value.failures]


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"solver": "gurobi"},
        {"solver": "highs", "method": "ipm", "threads": 8, "crossover": False},
        {"time_limit": 3600, "solver_options": {"presolve": "off", "parallel": "on"}},
        {"time_limit": 0.5, "solver_options": {"parallel": True}},
        {"method": None, "threads": None},
        {"threads": 10**400},
        {"solver": "gurobi", "solver_options": {}},
    ],
    ids=[
        "nothing",
        "another-solver",
        "highs-choices",
        "whole-seconds",
        "fraction",
        "nulls",
        "whole-number-beyond-a-float",
        "no-raw-option-for-another-solver",
    ],
)
def test_params_the_options_offer_are_accepted(params: dict[str, Any]) -> None:
    _OPTIONS.validate_params(params)


@pytest.mark.parametrize(
    ("params", "location"),
    [
        ({"colour": "blue"}, "colour"),
        ({"solver": "cplex"}, "solver"),
        ({"solver": 1}, "solver"),
        ({"threads": 0}, "threads"),
        ({"threads": 1.5}, "threads"),
        ({"threads": True}, "threads"),
        ({"time_limit": -1}, "time_limit"),
        ({"time_limit": False}, "time_limit"),
        ({"time_limit": "1h"}, "time_limit"),
        ({"time_limit": 10**400}, "time_limit"),
        ({"crossover": 10**400}, "crossover"),
        ({"crossover": "on"}, "crossover"),
        ({"solver_options": "presolve=off"}, "solver_options"),
        ({"solver_options": {"presolve": ["off"]}}, "solver_options.presolve"),
        ({"solver_options": {"presolve": None}}, "solver_options.presolve"),
        ({"solver": "gurobi", "method": "ipm"}, "method"),
        ({"solver_options": {"solution_file": "/tmp/x"}}, "solver_options.solution_file"),
        ({"solver": "gurobi", "solver_options": {"presolve": "off"}}, "solver_options.presolve"),
    ],
)
def test_a_param_the_options_do_not_offer_is_refused_at_its_location(
    params: dict[str, Any], location: str
) -> None:
    assert _refused_locations(params) == [location]


def test_narrowing_a_choice_keeps_only_the_values_offered() -> None:
    narrowed = _OPTIONS.build_with_allowed_values("solver", _choices("highs", "scip"))

    assert narrowed.get_option("solver").list_allowed_values() == ("highs",)
    assert narrowed.get_option("solver").default == "highs"


def test_narrowing_a_choice_takes_the_label_the_caller_offers() -> None:
    offered = (SolveOptionChoice(value="highs", label="TZ-HiGHS"),)

    narrowed = _OPTIONS.build_with_allowed_values("solver", offered)

    assert narrowed.get_option("solver").allowed_values == offered


def test_a_choice_declares_no_label_unless_one_is_given() -> None:
    assert _OPTIONS.get_option("solver").allowed_values == _choices("highs", "gurobi")
    assert all(
        choice.label is None for choice in _OPTIONS.get_option("solver").allowed_values or ()
    )


def test_an_open_choice_takes_every_offered_value_in_the_order_given() -> None:
    offered = _choices("gurobi", "highs")

    narrowed = _OPTIONS.build_with_allowed_values("threads", offered)

    assert narrowed.get_option("threads").allowed_values == offered


def test_narrowing_drops_a_default_the_machine_does_not_offer() -> None:
    narrowed = _OPTIONS.build_with_allowed_values("solver", _choices("gurobi"))

    assert narrowed.get_option("solver").list_allowed_values() == ("gurobi",)
    assert narrowed.get_option("solver").default is None


def test_the_revision_moves_when_an_option_changes() -> None:
    narrowed = _OPTIONS.build_with_allowed_values("solver", _choices("highs"))

    assert narrowed.revision != _OPTIONS.revision


def test_the_revision_moves_when_only_a_label_changes() -> None:
    narrowed = _OPTIONS.build_with_allowed_values(
        "solver", (SolveOptionChoice(value="highs", label="TZ-HiGHS"),)
    )
    relabelled = _OPTIONS.build_with_allowed_values(
        "solver", (SolveOptionChoice(value="highs", label="HiGHS"),)
    )

    assert narrowed.revision != relabelled.revision


def test_an_option_that_admits_any_value_lists_no_allowed_value() -> None:
    assert _OPTIONS.get_option("threads").list_allowed_values() == ()


@pytest.mark.parametrize(
    ("defaults", "chosen", "merged"),
    [
        ({"threads": 8}, {"threads": 2}, {"threads": 2}),
        ({"threads": 8, "time_limit": 60}, {"time_limit": None}, {"threads": 8, "time_limit": 60}),
        (
            {"solver_options": {"presolve": "off", "parallel": "on"}},
            {"solver_options": {"parallel": "off"}},
            {"solver_options": {"presolve": "off", "parallel": "off"}},
        ),
        ({"method": "ipm", "threads": 8}, {"solver": "gurobi"}, {"solver": "gurobi", "threads": 8}),
        (
            {"solver_options": {"presolve": "off"}},
            {"solver": "gurobi", "solver_options": {"parallel": "on"}},
            {"solver": "gurobi", "solver_options": {"parallel": "on"}},
        ),
        ({}, {"solver": "gurobi", "method": "ipm"}, {"solver": "gurobi", "method": "ipm"}),
    ],
    ids=[
        "chosen-wins",
        "unchosen-takes-the-default",
        "mapping-merges-by-key",
        "default-left-out-where-it-does-not-apply",
        "mapping-keeps-only-its-chosen-keys-where-the-default-does-not-apply",
        "chosen-kept-where-it-does-not-apply",
    ],
)
def test_merged_params_take_each_default_the_chosen_params_leave_out(
    defaults: dict[str, Any], chosen: dict[str, Any], merged: dict[str, Any]
) -> None:
    assert _OPTIONS.build_merged_params(defaults, chosen) == merged


def test_an_option_built_without_a_group_is_listed_under_other() -> None:
    # Act
    option = SolveOption(name="threads", value_type=SolveOptionType.INTEGER, description="Threads.")

    # Assert
    assert option.group == SolveOptionGroup(slug="other", label="Other")


@pytest.mark.parametrize("slug", ["highs", "pypsa", "gurobi", "a", "copt-2"])
def test_a_group_takes_any_slug_a_framework_names(slug: str) -> None:
    # Act
    group = SolveOptionGroup(slug=slug, label="Label")

    # Assert
    assert group.slug == slug


@pytest.mark.parametrize(
    "slug", ["", "HiGHS", "2opt", "-highs", "highs_mip", "highs mip", "highs\n"]
)
def test_a_group_refuses_a_slug_that_is_not_slug_shaped(slug: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError):
        SolveOptionGroup(slug=slug, label="Label")


@pytest.mark.parametrize(
    "value_type",
    [
        SolveOptionType.INTEGER,
        SolveOptionType.NUMBER,
        SolveOptionType.STRING,
        SolveOptionType.MAPPING,
    ],
)
def test_only_a_boolean_option_may_write_inputs(value_type: SolveOptionType) -> None:
    # Act
    with pytest.raises(ValidationError, match="only a boolean option writes inputs"):
        SolveOption(name="fix", value_type=value_type, description="Fixes it.", writes_inputs=True)
