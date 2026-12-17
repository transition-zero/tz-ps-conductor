"""Edit a stored workflow from Python."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import WorkflowChangedError
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import RUN_PROJECT, build_raise_gas_workflow
from tz_ps_testing.workflow_steps import set_marginal_cost
from tz_ps_workflow import (
    FunctionBody,
    LoopInput,
    Output,
    PassNumber,
    ProjectWorkflows,
    Var,
    Workflow,
)
from tz_ps_workflow._project_workflows import StoredWorkflow
from tz_ps_workflow.edits import (
    AddFinishCheck,
    AddFunction,
    AddNode,
    Before,
    Branch,
    DroppedValue,
    End,
    FinishCheckField,
    FinishCheckId,
    FrameBlock,
    MoveFinishCheck,
    NodeSlot,
    Pin,
    Readers,
    RemoveFinishCheck,
    RemoveFunction,
    RemoveNode,
    RewiredRead,
    SetVariables,
    SlotField,
    Source,
    Start,
    UpdateFinishCheck,
    UpdateFunction,
    UpdateNode,
)
from tz_ps_workflow.graph import ConditionStep, FinishCheck, LoopStep, StepCall, Variable
from tz_ps_workflow.steps import load, save

from tz_ps_conductor import Network

_NAME = "raise-gas"
_INPUT = NodeSlot(SlotField.INPUT)


@pytest.fixture()
def workflows() -> ProjectWorkflows:
    return ProjectWorkflows.get(RUN_PROJECT)


@pytest.fixture()
def stored(workflows: ProjectWorkflows) -> StoredWorkflow:
    built = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    return workflows.add(built, title="First")


def _build_cost_step(step_id: str) -> Branch:
    return Branch().add_step(step_id, set_marginal_cost, generator="coal", cost_per_mwh=80.0)


def test_an_edit_applies_every_operation_and_stores_one_version(
    workflows: ProjectWorkflows, stored: StoredWorkflow
) -> None:
    # Act
    edited = workflows.edit(
        _NAME,
        [
            RemoveNode("raise"),
            AddNode(_build_cost_step("raise-coal"), Before("save")),
            UpdateNode("load", new_id="load-base"),
            AddNode(_build_cost_step("aside"), Before("save"), Readers.KEEP),
        ],
        expected_version_id=stored.version.version_id,
        title="Raise coal",
    )

    # Assert
    expected = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load-base", load, Var("base"))
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .add_step("aside", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .add_step("save", save, Output("raise-coal"), as_new_version_of=Var("base"))
    )
    assert workflows.read_code(_NAME) == workflows.build_stored_code(expected)
    assert edited.stored.version.version_number == 2
    assert edited.given_ids == ("raise-coal", "aside")
    read = RewiredRead("save", _INPUT, Source(Output("raise")), Source(Output("raise-coal")))
    assert edited.rewired == (read,)
    assert edited.pinned == (Pin("save", _INPUT, Source(Output("raise-coal"))),)


def test_an_edit_of_a_version_the_workflow_has_left_stores_nothing(
    workflows: ProjectWorkflows, stored: StoredWorkflow
) -> None:
    # Arrange
    workflows.save(
        stored.workflow.add_variable("note", str, default=""),
        title="Second",
        expected_version_id=stored.version.version_id,
    )

    # Act / Assert
    with pytest.raises(WorkflowChangedError):
        workflows.edit(
            _NAME,
            [RemoveNode("raise")],
            expected_version_id=stored.version.version_id,
            title="Third",
        )
    assert len(workflows.list_versions(_NAME)) == 2


def test_an_edit_replaces_the_finished_when_test_of_a_loop(workflows: ProjectWorkflows) -> None:
    # Arrange
    stored = workflows.add(build_raise_gas_workflow(_NAME), title="First")
    of_the_loop = FrameBlock("raise-loop", "body")

    # Act
    edited = workflows.edit(
        _NAME,
        [
            AddFinishCheck(PassNumber() >= 2, Output("raise"), End(of_the_loop)),
            RemoveFinishCheck(FinishCheckId("raise-loop", 0)),
            UpdateFinishCheck(
                FinishCheckId("raise-loop", 0), {FinishCheckField.VALUE: LoopInput()}
            ),
            MoveFinishCheck(FinishCheckId("raise-loop", 0), Start(of_the_loop)),
        ],
        expected_version_id=stored.version.version_id,
        title="Stop after two passes",
    )

    # Assert
    [loop] = [step for step in edited.stored.workflow._graph.steps if isinstance(step, LoopStep)]
    assert loop.body[0] == FinishCheck(PassNumber() >= 2, LoopInput())
    assert len(loop.finish_checks) == 1
    assert edited.given_ids == (FinishCheckId("raise-loop", 0),)


@pytest.mark.parametrize("is_named", [True, False])
def test_a_read_named_inside_an_added_branch_stays_named_until_the_edit_ends(
    workflows: ProjectWorkflows, stored: StoredWorkflow, is_named: bool
) -> None:
    # Arrange
    named = (Output("first"),) if is_named else ()
    then = (
        Branch()
        .add_step("first", set_marginal_cost, generator="gas", cost_per_mwh=1.0)
        .add_step("second", set_marginal_cost, *named, generator="gas", cost_per_mwh=2.0)
    )
    frame = Branch().add_condition("pick", Var("is_gas"), then=then, otherwise=Branch())
    current = workflows.save(
        stored.workflow.add_variable("is_gas", bool, default=True),
        title="Second",
        expected_version_id=stored.version.version_id,
    )

    # Act
    edited = workflows.edit(
        _NAME,
        [AddNode(frame, Before("save")), AddNode(_build_cost_step("between"), Before("second"))],
        expected_version_id=current.version.version_id,
        title="Third",
    )

    # Assert
    [pick] = [step for step in edited.stored.workflow._graph.steps if step.step_id == "pick"]
    assert isinstance(pick, ConditionStep)
    second = pick.then[-1]
    assert isinstance(second, StepCall)
    assert second.arguments[0] == Output("first" if is_named else "between")


def test_an_edit_sets_the_variables_and_the_functions_of_a_workflow(
    workflows: ProjectWorkflows, stored: StoredWorkflow
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=80.0)
        .set_result(Output("raise-coal"))
    )
    spare = FunctionBody().add_parameter("net", Network).set_result(Var("net"))
    cost = Variable("cost", float, 80.0)
    network = Variable("network", NetworkRef, framework="pypsa")
    reads_cost = {NodeSlot(SlotField.KEYWORD, "cost_per_mwh"): Var("cost")}

    # Act
    edited = workflows.edit(
        _NAME,
        [
            SetVariables((cost, network), {"network": "base"}),
            AddFunction("top-up", body),
            AddFunction("spare", spare),
            AddNode(Branch().add_call("first", "top-up", cost=Var("cost")), Before("save")),
            UpdateFunction(
                "top-up", "raise-cost", (Variable("source", Network), cost), {"source": "net"}
            ),
            UpdateNode("raise-coal", reads_cost),
            RemoveFunction("spare"),
        ],
        expected_version_id=stored.version.version_id,
        title="Raise the cost in a function",
    )

    # Assert
    expected = (
        Workflow(_NAME)
        .add_network_variable("network", framework="pypsa")
        .add_variable("cost", float, default=80.0)
        .add_function(
            "raise-cost",
            FunctionBody()
            .add_parameter("source", Network)
            .add_parameter("cost", float, default=80.0)
            .add_step("raise-coal", set_marginal_cost, generator="coal", cost_per_mwh=Var("cost"))
            .set_result(Output("raise-coal")),
        )
        .add_step("load", load, Var("network"))
        .add_step("raise", set_marginal_cost, generator="gas", cost_per_mwh=60.0)
        .add_call("first", "raise-cost", cost=Var("cost"))
        .add_step("save", save, as_new_version_of=Var("network"))
    )
    assert workflows.read_code(_NAME) == workflows.build_stored_code(expected)
    assert edited.given_ids == ("first",)
    read = RewiredRead("save", _INPUT, Source(Output("raise")), Source(Output("first")))
    assert edited.rewired == (read,)


def test_an_edit_answers_the_plain_value_that_goes_with_a_parameter(
    workflows: ProjectWorkflows,
) -> None:
    # Arrange
    body = (
        FunctionBody()
        .add_parameter("net", Network)
        .add_parameter("cost", float, default=10.0)
        .set_result(Var("net"))
    )
    built = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_function("top-up", body)
        .add_step("load", load, Var("base"))
        .add_call("first", "top-up", cost=40.0)
        .add_step("save", save, as_new_version_of=Var("base"))
    )
    stored = workflows.add(built, title="First")

    # Act
    edited = workflows.edit(
        _NAME,
        [UpdateFunction("top-up", parameters=(Variable("net", Network),))],
        expected_version_id=stored.version.version_id,
        title="Take the cost out",
    )

    # Assert
    assert edited.dropped == (DroppedValue("first", "cost", 40.0),)
