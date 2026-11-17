from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_workflow import (
    BranchBody,
    BranchStart,
    BranchValue,
    Output,
    UnknownOutputAttributeError,
    Var,
    Workflow,
)
from tz_ps_workflow.graph import BranchesStep, StepCall
from tz_ps_workflow.steps import Set, calculate, load, solve, update_component

_PRICES = (80.0, 120.0)

_SOLAR_MW = 'sum(Generator[carrier="solar"].p_nom_opt)'


def build_workflow_reading_a_field_of_the_start() -> Workflow:
    """The branches start from a solve, and each branch reads one field of that SolveResult."""
    body = (
        BranchBody()
        .add_step(
            "set-price",
            update_component,
            BranchStart().network,
            "Generator",
            "grid",
            marginal_cost=Set(BranchValue("price")),
        )
        .add_step("solve", solve)
        .add_step("sizes", calculate, Output("solve").network, expression=_SOLAR_MW)
    )
    return (
        Workflow("start-fields")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("base-solve", solve)
        .add_branches("sweep", over={"price": _PRICES}, body=body)
    )


def test_a_field_read_on_the_start_builds_a_reference_that_holds_the_field_name() -> None:
    assert BranchStart().network == BranchStart(("network",))


def test_two_field_reads_on_the_start_hold_both_names_in_order() -> None:
    assert BranchStart().network.name == BranchStart(("network", "name"))


def test_a_branch_body_reads_a_field_of_the_start() -> None:
    workflow = build_workflow_reading_a_field_of_the_start()

    (*_, branches) = workflow._graph.steps
    assert isinstance(branches, BranchesStep)
    (set_price, *_rest) = branches.steps
    assert isinstance(set_price, StepCall)

    assert set_price.arguments[0] == BranchStart(("network",))


def test_the_generated_body_reads_the_field_off_the_branch_start_parameter(
    tmp_path: Path,
) -> None:
    target = tmp_path / "start_fields.py"

    build_workflow_reading_a_field_of_the_start().write(target)

    assert "branch_start.network," in target.read_text(encoding="utf-8")


def test_the_generated_module_parses_back_into_the_same_workflow(tmp_path: Path) -> None:
    """The generator writes every argument the step's signature names by keyword, so a graph
    read back is compared by the module it writes, not by its own arguments: decision 14 of
    #1438."""
    target = tmp_path / "first" / "start_fields.py"
    written_again = tmp_path / "second" / "start_fields.py"
    target.parent.mkdir()
    written_again.parent.mkdir()
    build_workflow_reading_a_field_of_the_start().write(target)

    Workflow.load_module(target).write(written_again)

    assert written_again.read_text(encoding="utf-8") == target.read_text(encoding="utf-8")


def test_a_field_the_start_does_not_have_is_refused_when_the_step_joins() -> None:
    body = BranchBody().add_step(
        "set-price",
        update_component,
        BranchStart().not_a_field,
        "Generator",
        "grid",
        marginal_cost=Set(BranchValue("price")),
    )
    workflow = (
        Workflow("start-fields")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("base-solve", solve)
    )

    with pytest.raises(UnknownOutputAttributeError) as refusal:
        workflow.add_branches("sweep", over={"price": _PRICES}, body=body)

    assert "not_a_field" in str(refusal.value)


@pytest.mark.parametrize("reference", [Output("solve"), BranchStart()])
def test_a_field_named_as_the_helper_still_reads_as_a_field(
    reference: Output | BranchStart,
) -> None:
    """A helper on the class is found by normal attribute lookup, so a public one shadows a
    field of that name and ``__getattr__`` never runs for it."""
    read = reference.build_field_read

    assert read.attributes[-1] == "build_field_read"
