from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_testing.workflow_steps import (
    Fuel,
    build_estimate,
    build_unchanged_network,
    calculate_component_count,
    set_fuel_cost,
    set_marginal_cost,
)
from tz_ps_workflow import (
    All,
    Branch,
    DuplicateStepError,
    Equal,
    MalformedNameError,
    MissingArgumentError,
    Not,
    NotAStepError,
    NotEqual,
    Output,
    ReservedNameError,
    StepNotFoundError,
    TypeMismatchError,
    UnknownOutputAttributeError,
    UnsupportedConditionError,
    UnsupportedValueError,
    Var,
    VariableNotFoundError,
    Workflow,
)
from tz_ps_workflow.steps import load, solve


def _start_workflow() -> Workflow:
    return (
        Workflow("price-check")
        .add_network_variable("base", framework="pypsa")
        .add_variable("gas_price", float, default=60.0)
        .add_variable("year", int, default=2030)
        .add_variable("label", str, default="high")
        .add_variable("fuel", Fuel, default=Fuel.GAS)
        .add_variable("is_strict", bool, default=False)
        .add_step("load", load, Var("base"))
    )


def _build_cap_gas() -> Branch:
    return Branch().add_step("cap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=50.0)


def test_add_condition_refuses_two_branches_that_give_different_types() -> None:
    with pytest.raises(TypeMismatchError, match="'if-expensive'.*Network.*int"):
        _start_workflow().add_condition(
            "if-expensive",
            Var("gas_price") > 50.0,
            then=Branch(),
            otherwise=Branch().add_step(
                "count", calculate_component_count, component_type="Generator"
            ),
        )


def test_a_step_after_a_condition_with_an_empty_branch_reads_the_type_of_its_input() -> None:
    workflow = (
        Workflow("counted")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("count", calculate_component_count, component_type="Generator")
        .add_variable("is_strict", bool, default=False)
        .add_condition("if-strict", Var("is_strict"), then=Branch(), otherwise=Branch())
    )

    with pytest.raises(TypeMismatchError, match="'cost'.*'net'.*int"):
        workflow.add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=35.0)


def test_the_first_step_of_a_branch_reads_the_type_of_the_step_before_the_condition() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    )

    with pytest.raises(TypeMismatchError, match="'cap-gas'.*'net'.*int"):
        workflow.add_condition(
            "if-expensive", Var("gas_price") > 50.0, then=_build_cap_gas(), otherwise=Branch()
        )


def test_a_step_after_a_condition_reads_the_output_of_its_branches() -> None:
    (
        _start_workflow()
        .add_condition(
            "if-expensive", Var("gas_price") > 50.0, then=_build_cap_gas(), otherwise=Branch()
        )
        .add_step("count", calculate_component_count, component_type="Generator")
    )


def test_add_condition_refuses_a_reference_that_is_not_a_bool() -> None:
    with pytest.raises(TypeMismatchError, match="'if-expensive'.*float.*bool"):
        _start_workflow().add_condition(
            "if-expensive", Var("gas_price"), then=Branch(), otherwise=Branch()
        )


@pytest.mark.parametrize("condition", [True, "gas", None], ids=repr)
def test_add_condition_refuses_a_value_that_is_not_a_condition(condition: object) -> None:
    with pytest.raises(UnsupportedConditionError, match="'if-expensive'"):
        _start_workflow().add_condition(
            "if-expensive",
            condition,  # type: ignore[arg-type]
            then=Branch(),
            otherwise=Branch(),
        )


@pytest.mark.parametrize(
    "condition",
    [
        Var("label") > 3,
        Var("gas_price") > "50",
        Var("is_strict") > 0,
        Output("load") > 3,
        Var("fuel") < Fuel.COAL,
        Var("year") < Var("label"),
    ],
    ids=["str-and-int", "float-and-str", "bool", "network", "enum", "two-references"],
)
def test_add_condition_refuses_an_order_of_values_that_are_not_both_numbers_or_strings(
    condition: object,
) -> None:
    with pytest.raises(TypeMismatchError, match="'if-expensive'"):
        _start_workflow().add_condition(
            "if-expensive",
            condition,  # type: ignore[arg-type]
            then=Branch(),
            otherwise=Branch(),
        )


def test_add_condition_accepts_an_order_of_numbers_or_of_strings() -> None:
    _start_workflow().add_condition(
        "if-expensive",
        All(
            Var("year") > 2029.5,
            Var("gas_price") >= Var("year"),
            Var("label") < "low",
            Var("gas_price") > 50,
        ),
        then=Branch(),
        otherwise=Branch(),
    )


@pytest.mark.parametrize(
    "condition",
    [
        Equal(Var("year"), "2030"),
        NotEqual(Var("fuel"), "gas"),
        Equal(Output("load"), 3),
        Equal(Var("year"), Var("label")),
        NotEqual(None, Var("gas_price")),
    ],
    ids=["int-and-str", "enum-and-str", "network", "two-references", "none"],
)
def test_add_condition_refuses_an_equality_of_values_of_different_types(
    condition: object,
) -> None:
    with pytest.raises(TypeMismatchError, match="'if-expensive'"):
        _start_workflow().add_condition(
            "if-expensive",
            condition,  # type: ignore[arg-type]
            then=Branch(),
            otherwise=Branch(),
        )


def test_add_condition_accepts_an_equality_of_values_of_one_type() -> None:
    _start_workflow().add_condition(
        "if-expensive",
        All(
            Equal(Var("fuel"), Fuel.GAS),
            Equal(2030, Var("year")),
            NotEqual(Var("gas_price"), Var("year")),
            Equal(Var("label"), "high"),
        ),
        then=Branch(),
        otherwise=Branch(),
    )


@pytest.mark.parametrize(
    "condition",
    [Equal(Var("label"), {"high", "low"}), Var("year") > Path("2030")],
    ids=["set", "path"],
)
def test_add_condition_refuses_a_side_that_is_not_a_plain_value(condition: object) -> None:
    with pytest.raises(UnsupportedValueError, match="'if-expensive'"):
        _start_workflow().add_condition(
            "if-expensive",
            condition,  # type: ignore[arg-type]
            then=Branch(),
            otherwise=Branch(),
        )


def test_add_condition_reads_the_fields_of_a_step_output() -> None:
    (
        _start_workflow()
        .add_step("estimate", build_estimate)
        .add_condition(
            "if-dear",
            All(
                Output("estimate").objective > Var("gas_price"),
                Not(Output("estimate").is_feasible),
            ),
            then=Branch().add_step(
                "cheaper",
                set_fuel_cost,
                Output("estimate").network,
                carrier="gas",
                cost_per_mwh=1.0,
            ),
            otherwise=Branch().add_step(
                "same", set_fuel_cost, Output("estimate").network, carrier="gas", cost_per_mwh=2.0
            ),
        )
    )


def test_add_condition_refuses_an_order_on_the_objective_of_a_solve() -> None:
    """A solve that is not feasible has no objective."""
    workflow = _start_workflow().add_step("solve", solve)

    with pytest.raises(TypeMismatchError, match=r"float \| None.*two numbers"):
        workflow.add_condition(
            "if-dear",
            Output("solve").objective > Var("gas_price"),
            then=Branch(),
            otherwise=Branch(),
        )


@pytest.mark.parametrize(
    ("reference", "expected"),
    [
        (Output("solve").is_optimal, "'solve'.*'is_optimal'"),
        (Output("load").name, "'load'.*Network.*'name'"),
        (Output("solve").network.name, "'solve'.*Network.*'name'"),
    ],
    ids=["model", "network", "field-of-a-field"],
)
def test_add_condition_refuses_a_field_that_the_output_does_not_have(
    reference: Output, expected: str
) -> None:
    workflow = _start_workflow().add_step("solve", solve)

    with pytest.raises(UnknownOutputAttributeError, match=expected):
        workflow.add_condition("if-dear", reference, then=Branch(), otherwise=Branch())


def test_a_step_in_a_branch_reads_a_step_before_the_condition() -> None:
    _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    ).add_condition(
        "if-expensive",
        Var("gas_price") > 50.0,
        then=Branch().add_step(
            "cap-gas", set_fuel_cost, Output("load"), carrier="gas", cost_per_mwh=50.0
        ),
        otherwise=Branch().add_step(
            "keep", set_fuel_cost, Output("load"), carrier="gas", cost_per_mwh=60.0
        ),
    )


def test_a_step_after_a_condition_cannot_read_a_step_inside_a_branch() -> None:
    workflow = _start_workflow().add_condition(
        "if-expensive", Var("gas_price") > 50.0, then=_build_cap_gas(), otherwise=Branch()
    )

    with pytest.raises(StepNotFoundError, match="'cap-gas'"):
        workflow.add_step("count", calculate_component_count, Output("cap-gas"), "Generator")


def test_a_step_in_one_branch_cannot_read_a_step_in_the_other() -> None:
    with pytest.raises(StepNotFoundError, match="'cap-gas'"):
        _start_workflow().add_condition(
            "if-expensive",
            Var("gas_price") > 50.0,
            then=_build_cap_gas(),
            otherwise=Branch().add_step(
                "keep", set_fuel_cost, Output("cap-gas"), carrier="gas", cost_per_mwh=60.0
            ),
        )


@pytest.mark.parametrize(
    ("condition_id", "then", "otherwise"),
    [
        ("load", Branch(), Branch()),
        ("if-expensive", Branch().add_step("load", load, Var("base")), Branch()),
        ("if-expensive", _build_cap_gas(), _build_cap_gas()),
        ("cap-gas", _build_cap_gas(), Branch()),
    ],
    ids=["condition", "step-in-a-branch", "both-branches", "condition-and-its-step"],
)
def test_add_condition_refuses_an_id_that_the_workflow_already_holds(
    condition_id: str, then: Branch, otherwise: Branch
) -> None:
    with pytest.raises(DuplicateStepError):
        _start_workflow().add_condition(
            condition_id, Var("is_strict"), then=then, otherwise=otherwise
        )


def test_a_branch_refuses_an_id_that_it_already_holds() -> None:
    branch = _build_cap_gas()

    with pytest.raises(DuplicateStepError, match="'cap-gas'"):
        branch.add_step("cap-gas", set_fuel_cost, carrier="gas", cost_per_mwh=40.0)


def test_a_branch_refuses_a_function_with_no_step_decorator_at_once() -> None:
    with pytest.raises(NotAStepError, match="'build_unchanged_network'"):
        Branch().add_step("plain", build_unchanged_network)


@pytest.mark.parametrize(
    ("branch", "error"),
    [
        (
            Branch().add_step("cost", set_fuel_cost, carrier="gas", cost_per_mwh=Var("label")),
            TypeMismatchError,
        ),
        (
            Branch().add_step("cost", set_fuel_cost, carrier="gas", cost_per_mwh=Var("nowhere")),
            VariableNotFoundError,
        ),
    ],
    ids=["type", "variable"],
)
def test_a_branch_checks_its_references_when_its_condition_joins_the_workflow(
    branch: Branch, error: type[Exception]
) -> None:
    with pytest.raises(error, match="'cost'|'nowhere'"):
        _start_workflow().add_condition(
            "if-strict", Var("is_strict"), then=branch, otherwise=Branch()
        )


@pytest.mark.parametrize(
    "then",
    [Branch(), Branch().add_step("cost", set_fuel_cost, carrier="gas", cost_per_mwh=1.0)],
    ids=["empty", "implicit-input"],
)
def test_a_condition_with_no_step_before_it_refuses_a_branch_that_needs_its_input(
    then: Branch,
) -> None:
    workflow = (
        Workflow("first")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_strict", bool)
    )

    with pytest.raises(MissingArgumentError, match="'if-strict'"):
        workflow.add_condition(
            "if-strict",
            Var("is_strict"),
            then=then,
            otherwise=Branch().add_step("load", load, Var("base")),
        )


def test_a_condition_with_no_step_before_it_accepts_branches_that_name_their_inputs() -> None:
    (
        Workflow("first")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="pypsa")
        .add_variable("is_strict", bool)
        .add_condition(
            "if-strict",
            Var("is_strict"),
            then=Branch().add_step("load", load, Var("base")),
            otherwise=Branch().add_step("load-other", load, Var("other")),
        )
        .add_step("count", calculate_component_count, component_type="Generator")
    )


def _start_with_no_step() -> Workflow:
    return (
        Workflow("first")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="pypsa")
        .add_variable("is_strict", bool)
        .add_variable("is_late", bool)
    )


def test_a_nested_condition_with_no_step_before_it_takes_branches_that_name_their_inputs(
    tmp_path: Path,
) -> None:
    inner = Branch().add_condition(
        "if-late",
        Var("is_late"),
        then=Branch().add_step("load", load, Var("base")),
        otherwise=Branch().add_step("load-other", load, Var("other")),
    )
    (
        _start_with_no_step()
        .add_condition(
            "if-strict",
            Var("is_strict"),
            then=inner,
            otherwise=Branch().add_step("load-third", load, Var("base")),
        )
        .add_step("count", calculate_component_count, component_type="Generator")
        .write(tmp_path / "first.py")
    )

    text = (tmp_path / "first.py").read_text(encoding="utf-8")
    assert '            if_late_output = load(base, id="load")\n' in text
    assert "        if_strict_output = if_late_output\n" in text


def test_a_nested_condition_with_no_step_before_it_refuses_an_empty_branch() -> None:
    inner = Branch().add_condition(
        "if-late",
        Var("is_late"),
        then=Branch().add_step("load", load, Var("base")),
        otherwise=Branch(),
    )

    with pytest.raises(MissingArgumentError, match="'if-late'"):
        _start_with_no_step().add_condition(
            "if-strict",
            Var("is_strict"),
            then=inner,
            otherwise=Branch().add_step("load-third", load, Var("base")),
        )


def test_a_condition_inside_a_branch_reads_the_input_of_the_outer_branch() -> None:
    workflow = _start_workflow().add_step(
        "count", calculate_component_count, component_type="Generator"
    )
    inner = Branch().add_condition(
        "if-expensive", Var("gas_price") > 50.0, then=_build_cap_gas(), otherwise=Branch()
    )

    with pytest.raises(TypeMismatchError, match="'cap-gas'.*'net'.*int"):
        workflow.add_condition("if-strict", Var("is_strict"), then=inner, otherwise=Branch())


def test_a_condition_inside_a_branch_refuses_branches_that_give_different_types() -> None:
    inner = Branch().add_condition(
        "if-expensive",
        Var("gas_price") > 50.0,
        then=_build_cap_gas(),
        otherwise=Branch().add_step("count", calculate_component_count, component_type="Generator"),
    )

    with pytest.raises(TypeMismatchError, match="'if-expensive'"):
        _start_workflow().add_condition(
            "if-strict", Var("is_strict"), then=inner, otherwise=Branch()
        )


def test_add_condition_refuses_a_name_that_the_generated_module_already_holds() -> None:
    workflow = _start_workflow().add_variable("if_expensive_output", float, default=1.0)

    with pytest.raises(ReservedNameError, match="'if_expensive_output'"):
        workflow.add_condition("if-expensive", Var("is_strict"), then=Branch(), otherwise=Branch())


def test_add_condition_refuses_a_malformed_id() -> None:
    with pytest.raises(MalformedNameError, match="'if_expensive'"):
        _start_workflow().add_condition(
            "if_expensive", Var("is_strict"), then=Branch(), otherwise=Branch()
        )
