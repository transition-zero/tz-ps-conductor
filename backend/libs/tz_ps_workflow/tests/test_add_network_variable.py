from __future__ import annotations

import types
from collections.abc import Callable
from typing import Annotated

import pytest
from tz_ps_models import NetworkRef, VersionId
from tz_ps_models import UnknownFrameworkError as ModelsUnknownFrameworkError
from tz_ps_testing.workflow_steps import (
    calculate_component_count,
    load,
    set_description,
    set_marginal_cost,
)
from tz_ps_workflow import (
    Branch,
    FrameworkMismatchError,
    FunctionBody,
    LoopBody,
    LoopInput,
    MalformedNameError,
    OfFramework,
    OnLimit,
    Output,
    StepNotFoundError,
    TypeMismatchError,
    UndeclaredFrameworkError,
    UnknownFrameworkError,
    UnsupportedVariableTypeError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import save, solve

from tz_ps_conductor import Network

_PAIRED_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import Recovery, step


@step(name="paired.keep_first", version=1, recovery=Recovery.RECOMPUTE)
def keep_first(net: Network, other: Network) -> Network:
    return net


@step(name="paired.count_both", version=1, recovery=Recovery.RECOMPUTE)
def count_both(net: Network, other: Network) -> int:
    return 2
"""

_UNDECLARED_FRAMEWORK_STEPS = """\
from tz_ps_models import NetworkRef
from tz_ps_workflow import Recovery, step


@step(name="undeclared.build_network_ref", version=1, recovery=Recovery.RECOMPUTE)
def build_network_ref(name: str) -> NetworkRef:
    return NetworkRef(project="Demo", name=name)
"""


_OPTIONAL_NETWORK_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import Recovery, step


@step(name="optional.find_network", version=1, recovery=Recovery.RECOMPUTE)
def find_network(net: Network) -> Network | None:
    return net


@step(name="optional.keep_network", version=1, recovery=Recovery.RECOMPUTE)
def keep_network(net: Network | None) -> Network | None:
    return net


@step(name="optional.build_none", version=1, recovery=Recovery.RECOMPUTE)
def build_none(net: Network | None) -> None:
    return None
"""


@pytest.fixture
def paired_steps(build_step_module: Callable[[str, str], types.ModuleType]) -> types.ModuleType:
    return build_step_module("paired_steps", _PAIRED_STEPS)


@pytest.fixture
def undeclared_framework_steps(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> types.ModuleType:
    return build_step_module("undeclared_framework_steps", _UNDECLARED_FRAMEWORK_STEPS)


@pytest.fixture
def optional_network_steps(
    build_step_module: Callable[[str, str], types.ModuleType],
) -> types.ModuleType:
    return build_step_module("optional_network_steps", _OPTIONAL_NETWORK_STEPS)


def _start_saved_network() -> Workflow:
    return (
        Workflow("pick")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool)
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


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


def test_add_network_variable_refuses_a_framework_that_nothing_registers() -> None:
    with pytest.raises(
        UnknownFrameworkError, match="'base' is 'pyspa'.*registers 'Calliope', 'PyPSA'"
    ):
        Workflow("raise-gas").add_network_variable("base", framework="pyspa")


def test_an_unknown_framework_is_the_unknown_framework_error_of_the_models() -> None:
    with pytest.raises(ModelsUnknownFrameworkError):
        Workflow("raise-gas").add_network_variable("base", framework="pyspa")


def test_add_network_variable_keeps_the_spelling_of_a_registered_framework() -> None:
    workflow = (
        Workflow("raise-gas")
        .add_network_variable("base", framework=" PyPSA ")
        .add_step("load", load, Var("base"))
    )

    assert workflow.list_network_frameworks("load") == [("version", " PyPSA ")]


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


def test_the_builder_gives_the_framework_of_the_value_of_a_loop_that_continues_at_its_limit() -> (
    None
):
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step("cost", set_marginal_cost, LoopInput(), generator="gas", cost_per_mwh=1.0)
    )
    workflow = (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_loop_until("cut-loop", max_passes=3, body=body, on_limit=OnLimit.CONTINUE)
        .add_step(
            "cost-after", set_marginal_cost, Output("cut-loop").value, "gas", cost_per_mwh=2.0
        )
    )

    assert workflow.list_network_frameworks("cost-after") == [("net", "pypsa")]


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


def test_a_loop_refuses_a_body_that_gives_a_network_of_no_declared_framework(
    undeclared_framework_steps: types.ModuleType,
) -> None:
    body = (
        LoopBody()
        .set_finished_when(Var("is_done"), value=LoopInput())
        .add_step("named", undeclared_framework_steps.build_network_ref, "calliope-net")
    )

    with pytest.raises(
        FrameworkMismatchError,
        match=(
            "the loop 'pick-loop' starts with a pypsa network, and the last step of its body "
            "gives a network of no declared framework"
        ),
    ):
        _start_saved_network().add_loop_until("pick-loop", max_passes=3, body=body)


def test_a_loop_refuses_a_body_that_gives_a_framework_to_a_start_of_no_declared_framework(
    undeclared_framework_steps: types.ModuleType,
) -> None:
    body = (
        LoopBody()
        .set_finished_when(Var("is_done"), value=LoopInput())
        .add_step("load-base", load, Var("base"))
        .add_step("save-base", save, as_new_version_of=Var("base"))
    )
    workflow = (
        Workflow("pick")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool)
        .add_step("named", undeclared_framework_steps.build_network_ref, "calliope-net")
    )

    with pytest.raises(
        FrameworkMismatchError,
        match=(
            "the loop 'pick-loop' starts with a network of no declared framework, and the last "
            "step of its body gives a pypsa network"
        ),
    ):
        workflow.add_loop_until("pick-loop", max_passes=3, body=body)


@pytest.mark.parametrize("given", ["stop-value", "last-step"])
def test_a_loop_over_a_network_or_none_takes_none_from_its_stop_value_and_its_last_step(
    optional_network_steps: types.ModuleType, given: str
) -> None:
    keep = optional_network_steps.keep_network
    bodies = {
        "stop-value": LoopBody()
        .set_finished_when(Var("is_done"), value=None)
        .add_step("keep", keep, LoopInput()),
        "last-step": LoopBody()
        .set_finished_when(Var("is_done"), value=LoopInput())
        .add_step("keep", keep, LoopInput())
        .add_step("drop", optional_network_steps.build_none, LoopInput()),
    }
    workflow = (
        Workflow("maybe")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_done", bool)
        .add_step("load", load, Var("base"))
        .add_step("find", optional_network_steps.find_network)
        .add_loop_until("maybe-loop", max_passes=3, body=bodies[given])
    )

    assert workflow.list_network_frameworks("keep") == [("net", "pypsa")]


def test_a_loop_refuses_a_stop_value_that_is_a_network_ref_written_inline() -> None:
    inline = NetworkRef(project="Demo", name="calliope-net", version_id=VersionId("v9"))
    body = (
        LoopBody()
        .set_finished_when(Var("is_done"), value=inline)
        .add_step("load-input", load, LoopInput())
        .add_step("save-input", save, as_new_version_of=Var("base"))
    )

    with pytest.raises(
        FrameworkMismatchError,
        match=(
            "the loop 'pick-loop' starts with a pypsa network, and its stop value gives a "
            "network of no declared framework"
        ),
    ):
        _start_saved_network().add_loop_until("pick-loop", max_passes=3, body=body)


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


@pytest.mark.parametrize(
    ("then", "otherwise", "message"),
    [
        ("saved", "named", "a pypsa network from then and a network of no declared framework"),
        ("named", "saved", "a network of no declared framework from then and a pypsa network"),
    ],
    ids=["otherwise-undeclared", "then-undeclared"],
)
def test_a_condition_refuses_a_branch_that_gives_a_network_of_no_declared_framework(
    undeclared_framework_steps: types.ModuleType, then: str, otherwise: str, message: str
) -> None:
    branches = {
        "saved": Branch().add_step("save", save, Output("load"), as_new_version_of=Var("base")),
        "named": Branch().add_step(
            "named", undeclared_framework_steps.build_network_ref, "calliope-net"
        ),
    }
    workflow = (
        Workflow("pick")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_other", bool)
        .add_step("load", load, Var("base"))
    )

    with pytest.raises(FrameworkMismatchError, match=f"the condition 'pick-net' gives {message}"):
        workflow.add_condition(
            "pick-net", Var("is_other"), then=branches[then], otherwise=branches[otherwise]
        )


def test_a_call_gives_the_framework_of_the_network_its_function_returns(
    paired_steps: types.ModuleType,
) -> None:
    # Arrange
    second = (
        FunctionBody()
        .add_parameter("first", Network)
        .add_parameter("second", Network)
        .set_result(Var("second"))
    )
    workflow = (
        Workflow("pick")
        .add_network_variable("base", framework="pypsa")
        .add_network_variable("other", framework="calliope")
        .add_function("pick-second", second)
        .add_step("load", load, Var("base"))
        .add_step("load-other", load, Var("other"))
        .add_call("pick", "pick-second", first=Output("load"), second=Output("load-other"))
    )

    # Act / Assert
    with pytest.raises(FrameworkMismatchError, match="'keep'.*'calliope'.*'pypsa'"):
        workflow.add_step("keep", paired_steps.keep_first, Output("pick"), Output("load"))
