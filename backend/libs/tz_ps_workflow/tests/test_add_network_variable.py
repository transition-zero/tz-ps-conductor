from __future__ import annotations

import types
from collections.abc import Callable
from typing import Annotated

import pytest
from tz_ps_models import NetworkRef, VersionId
from tz_ps_testing.workflow_steps import (
    calculate_component_count,
    load,
    set_description,
    set_marginal_cost,
)
from tz_ps_workflow import (
    Branch,
    FrameworkMismatchError,
    LoopBody,
    LoopInput,
    MalformedNameError,
    OfFramework,
    Output,
    StepNotFoundError,
    TypeMismatchError,
    UndeclaredFrameworkError,
    UnsupportedVariableTypeError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import save, solve

_PAIRED_STEPS = """\
from tz_ps_composer import Network
from tz_ps_workflow import Recovery, step


@step(name="paired.keep_first", version=1, recovery=Recovery.RECOMPUTE)
def keep_first(net: Network, other: Network) -> Network:
    return net


@step(name="paired.count_both", version=1, recovery=Recovery.RECOMPUTE)
def count_both(net: Network, other: Network) -> int:
    return 2
"""


@pytest.fixture
def paired_steps(build_step_module: Callable[[str, str], types.ModuleType]) -> types.ModuleType:
    """Steps that read two networks."""
    return build_step_module("paired_steps", _PAIRED_STEPS)


@pytest.mark.parametrize(
    "value_type",
    [NetworkRef, Annotated[NetworkRef, OfFramework("pypsa")]],
    ids=["plain", "annotated"],
)
def test_add_variable_refuses_a_network_and_names_add_network_variable(value_type: type) -> None:
    with pytest.raises(
        UnsupportedVariableTypeError,
        match="the variable 'base' names a network; add it with add_network_variable",
    ):
        Workflow("raise-gas").add_variable("base", value_type)


def test_add_network_variable_refuses_a_call_with_no_framework() -> None:
    add_network_variable: Callable[..., Workflow] = Workflow("raise-gas").add_network_variable

    with pytest.raises(TypeError, match="framework"):
        add_network_variable("base")


@pytest.mark.parametrize("framework", ["", "   "], ids=["empty", "blank"])
def test_add_network_variable_refuses_a_blank_framework(framework: str) -> None:
    with pytest.raises(MalformedNameError, match="'base'"):
        Workflow("raise-gas").add_network_variable("base", framework=framework)


@pytest.mark.parametrize("framework", [None, 3, OfFramework("pypsa")], ids=repr)
def test_add_network_variable_refuses_a_framework_that_is_not_a_str(framework: object) -> None:
    add_network_variable: Callable[..., Workflow] = Workflow("raise-gas").add_network_variable

    with pytest.raises(TypeMismatchError, match="'base'"):
        add_network_variable("base", framework=framework)


def test_add_network_variable_refuses_a_default_that_is_not_a_network_ref() -> None:
    with pytest.raises(TypeMismatchError, match="'base'"):
        Workflow("cut-gas").add_network_variable("base", framework="pypsa", default="one-bus")


def test_load_refuses_a_network_ref_written_inline_and_names_add_network_variable() -> None:
    inline = NetworkRef(project="Demo", name="one-bus", version_id=VersionId("v3"))

    with pytest.raises(
        UndeclaredFrameworkError,
        match=(
            "the step 'load' reads its network from a network variable; add one with "
            "add_network_variable"
        ),
    ):
        Workflow("cut-gas").add_step("load", load, inline)


def test_the_builder_gives_the_framework_of_each_network_that_a_step_receives() -> None:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("cost", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
        .add_loop_until("cut-loop", max_passes=3, body=body)
        .add_step("count", calculate_component_count, component_type="Generator")
        .add_step("load-other", load, Var("other"))
        .add_step("save", save, Output("cut-loop"), as_new_version_of=Var("base"))
    )

    frameworks = {
        step_id: workflow.list_network_frameworks(step_id)
        for step_id in ("load", "solve", "cost", "count", "load-other", "save")
    }

    assert frameworks == {
        "load": [("version", "pypsa")],
        "solve": [("net", "pypsa")],
        "cost": [("net", "pypsa")],
        "count": [("net", "pypsa")],
        "load-other": [("version", "calliope")],
        "save": [("net", "pypsa"), ("as_new_version_of", "pypsa")],
    }


def test_the_builder_gives_the_framework_of_a_network_that_a_step_reads_from_a_field() -> None:
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step(
            "keep", set_marginal_cost, Output("solve").network, generator="gas", cost_per_mwh=1.0
        )
    )

    assert workflow.list_network_frameworks("keep") == [("net", "pypsa")]


def test_the_builder_gives_no_framework_for_a_field_that_holds_no_network() -> None:
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("describe", set_description, Output("solve").network, Output("solve").objective)
    )

    assert workflow.list_network_frameworks("describe") == [("net", "pypsa")]


def test_the_builder_gives_the_framework_of_a_network_from_the_step_before_a_branch() -> None:
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_cheap", bool)
        .add_step("load", load, Var("base"))
        .add_condition(
            "if-cheap",
            Var("is_cheap"),
            then=Branch().add_step("cost", set_marginal_cost, generator="gas", cost_per_mwh=1.0),
            otherwise=Branch(),
        )
        .add_step("count", calculate_component_count, component_type="Generator")
    )

    assert (
        workflow.list_network_frameworks("cost"),
        workflow.list_network_frameworks("count"),
    ) == ([("net", "pypsa")], [("net", "pypsa")])


def test_list_network_frameworks_refuses_an_id_that_is_no_step_call() -> None:
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_cheap", bool)
        .add_step("load", load, Var("base"))
        .add_condition("if-cheap", Var("is_cheap"), then=Branch(), otherwise=Branch())
    )

    with pytest.raises(StepNotFoundError, match="'if-cheap'"):
        workflow.list_network_frameworks("if-cheap")


def test_a_step_that_gives_a_network_refuses_networks_of_two_frameworks(
    paired_steps: types.ModuleType,
) -> None:
    workflow = (
        Workflow("pair")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
        .add_step("load-other", load, Var("other"))
    )

    with pytest.raises(FrameworkMismatchError, match="'keep'.*'calliope'.*'pypsa'"):
        workflow.add_step("keep", paired_steps.keep_first, Output("load"), Output("load-other"))


def test_a_step_that_gives_no_network_reads_networks_of_two_frameworks(
    paired_steps: types.ModuleType,
) -> None:
    workflow = (
        Workflow("pair")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
        .add_step("load-other", load, Var("other"))
        .add_step("count", paired_steps.count_both, Output("load"), Output("load-other"))
    )

    assert workflow.list_network_frameworks("count") == [
        ("net", "pypsa"),
        ("other", "calliope"),
    ]


def test_a_step_takes_networks_whose_frameworks_differ_in_case_alone(
    paired_steps: types.ModuleType,
) -> None:
    workflow = (
        Workflow("pair")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="PyPSA")
        .add_step("load", load, Var("base"))
        .add_step("load-other", load, Var("other"))
        .add_step("keep", paired_steps.keep_first, Output("load"), Output("load-other"))
    )

    assert workflow.list_network_frameworks("keep") == [("net", "pypsa"), ("other", "PyPSA")]


def test_a_loop_refuses_a_body_that_gives_a_network_of_another_framework() -> None:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("load-other", load, Var("other"))
    )
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
    )

    with pytest.raises(FrameworkMismatchError, match="'cut-loop'.*pypsa.*last step.*calliope"):
        workflow.add_loop_until("cut-loop", max_passes=3, body=body)


def test_a_loop_refuses_a_stop_value_that_is_a_network_of_another_framework() -> None:
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("load-other", load, Var("other"))
        .set_finished_when(Output("solve").is_feasible, value=Output("load-other"))
        .add_step("cost", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_step("load", load, Var("base"))
    )

    with pytest.raises(FrameworkMismatchError, match="'cut-loop'.*pypsa.*stop value.*calliope"):
        workflow.add_loop_until("cut-loop", max_passes=3, body=body)


def test_a_condition_refuses_branches_that_give_networks_of_two_frameworks() -> None:
    workflow = (
        Workflow("pick")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_variable("is_other", bool)
    )

    with pytest.raises(FrameworkMismatchError, match="'if-other'.*calliope.*pypsa"):
        workflow.add_condition(
            "if-other",
            Var("is_other"),
            then=Branch().add_step("load-other", load, Var("other")),
            otherwise=Branch().add_step("load", load, Var("base")),
        )
