"""The write direction of the JSON form: a document replayed as builder calls.

The round trip is the subject. A form is built from a workflow, replayed, and the form of
the replayed workflow compared with the first: anything the replay drops or changes shows
as a difference.
"""

from __future__ import annotations

import ast
import inspect
from collections.abc import Sequence
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, get_args

import pytest
from pydantic import MISSING, Field, JsonValue
from tz_ps_http import workflow_forms, workflow_replay
from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.workflow_forms import WorkflowForm, WorkflowStepNode, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_workflow import All, Branch, LoopBody, LoopInput, Not, Output, Var, Workflow
from tz_ps_workflow import Any as AnyOf
from tz_ps_workflow.graph import LoopStep, StepCall
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    Set,
    check_predicate,
    load,
    save,
    solve,
    update_component,
)

pytestmark = pytest.mark.usefixtures("registered_frameworks")


def _build_raise_gas() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until(
            "raise-loop",
            max_passes=Var("max_passes"),
            body=(
                LoopBody()
                .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
                .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
                .add_step(
                    "raise",
                    update_component,
                    LoopInput(),
                    component_type="Generator",
                    name="gas",
                    p_nom=Add(Var("step_mw")),
                )
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_every_marker() -> Workflow:
    """One workflow that makes the form write every marker and node kind it can, beside
    the loop and the references that `raise-gas` covers."""
    return (
        Workflow("every-marker")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_short", bool, default=False)
        .add_variable("cut", float, default=0.5)
        .add_step("load", load, Var("base"))
        .add_condition(
            "is-gas",
            All(Var("is_short"), Not(AnyOf(Var("is_short"), Var("cut") < 1.0))),
            then=Branch().add_step(
                "set", update_component, component_type="Generator", name="gas", p_max_pu=Set(1.0)
            ),
            otherwise=Branch().add_step(
                "scale",
                update_component,
                component_type="Generator",
                name="gas",
                p_nom=Scale(Var("cut")),
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _get_step_node(form: WorkflowForm, index: int) -> WorkflowStepNode:
    node = form.steps[index]
    assert isinstance(node, WorkflowStepNode)
    return node


def _find_call(steps: Sequence[object], step_id: str) -> StepCall:
    found = next(step for step in steps if getattr(step, "step_id", None) == step_id)
    assert isinstance(found, StepCall)
    return found


def _find_loop(workflow: Workflow, step_id: str) -> LoopStep:
    found = next(step for step in workflow._graph.steps if step.step_id == step_id)
    assert isinstance(found, LoopStep)
    return found


def _replay(workflow: Workflow) -> WorkflowForm:
    form = build_workflow_form(workflow._graph)
    return build_workflow_form(build_workflow(form)._graph)


@pytest.mark.parametrize(
    "build", [_build_raise_gas, _build_every_marker], ids=["raise-gas", "every-marker"]
)
def test_a_form_replays_into_a_workflow_whose_form_is_equal(build: object) -> None:
    workflow = build()  # type: ignore[operator]

    assert _replay(workflow) == build_workflow_form(workflow._graph)


def _list_markers(value: object) -> set[str]:
    if isinstance(value, dict):
        return {key for key in value if key.startswith("$")} | {
            marker for held in value.values() for marker in _list_markers(held)
        }
    if isinstance(value, list):
        return {marker for held in value for marker in _list_markers(held)}
    return set()


@pytest.mark.inspects_code
def test_the_replay_knows_every_marker_the_form_can_write() -> None:
    """The handover to a later milestone. Milestone 1c adds `$difference`,
    `$relative_difference` and `$pass_number` to the form; this fails, naming each, until
    the replay knows them.

    The markers are read from `workflow_forms`'s own source rather than from a sample
    workflow, so a marker no sample reaches is caught too.
    """
    written = _list_written_markers()

    assert written - workflow_replay.KNOWN_MARKERS == set()
    assert written, "no marker was found in the source, so this test proves nothing"


def _list_written_markers() -> set[str]:
    """Every `"$..."` literal in the module that writes the form."""
    source = Path(inspect.getfile(workflow_forms)).read_text(encoding="utf-8")
    return {
        node.value
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and node.value.startswith("$")
    }


def test_the_replay_knows_every_node_kind_the_form_can_write() -> None:
    kinds = {
        get_args(node.model_fields["kind"].annotation)[0]
        for node in (
            workflow_forms.WorkflowStepNode,
            workflow_forms.WorkflowConditionNode,
            workflow_forms.WorkflowLoopUntilNode,
            workflow_forms.WorkflowFinishedWhenNode,
        )
    }

    assert kinds == {"step", "condition", "loop_until", "finished_when"}


def test_a_json_object_becomes_the_model_its_parameter_is_annotated_with() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)

    replayed = build_workflow(form)

    check = _find_call(replayed._graph.steps, "check-gas")
    assert dict(check.keywords)["has_component"] == ComponentId(
        component_type="Generator", name="gas"
    )


def test_a_string_becomes_the_enum_member_its_parameter_is_annotated_with() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)

    replayed = build_workflow(form)

    solve_step = _find_call(_find_loop(replayed, "raise-loop").body, "solve")
    assert dict(solve_step.keywords)["on_infeasible"] is OnInfeasible.CONTINUE


def test_a_whole_number_becomes_a_float_where_the_parameter_is_annotated_float() -> None:
    """Strict pydantic lets an int stand for a float, so the builder would hold 20 and the
    generated code would read `step_mw=20`, not `step_mw=20.0`."""
    form = build_workflow_form(_build_raise_gas()._graph)
    form.variables[1].default = 20  # as a JSON client writes 20.0

    replayed = build_workflow(form)

    default = replayed._graph.get_variable("step_mw").default
    assert isinstance(default, float)
    assert default == 20.0


def test_a_step_this_server_does_not_install_is_refused_at_its_path() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)
    _get_step_node(form, 0).step = "nobody.loads"

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "steps.0.step"


def test_a_variable_type_this_server_does_not_know_is_refused_at_its_path() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)
    form.variables[0].type = "Spaceship"

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "variables.0.type"


def test_a_marker_this_server_does_not_know_is_refused() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)
    _get_step_node(form, 0).input = {"$teleport": "base"}

    with pytest.raises(InvalidWorkflowError, match="marker"):
        build_workflow(form)


def test_a_refusal_of_the_builder_names_the_path_in_the_form() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)
    _get_step_node(form, 0).input = {"$var": "absent"}

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "steps.0"


def test_an_annotated_tuple_parameter_converts_as_a_plain_one_does() -> None:
    """``get_annotations`` keeps the ``Annotated`` wrapper, so a dispatch on ``get_origin``
    sees ``Annotated`` and skips every conversion branch."""
    converted = workflow_replay._build_conversion(["a", "b"], Annotated[tuple[str, str], Field()])

    assert converted == workflow_replay._build_conversion(["a", "b"], tuple[str, str])


def test_an_annotated_enum_parameter_converts_as_a_plain_one_does() -> None:
    converted = workflow_replay._build_conversion("continue", Annotated[OnInfeasible, Field()])

    assert converted == workflow_replay._build_conversion("continue", OnInfeasible)


def test_a_list_of_models_converts_each_member() -> None:
    """A list annotation whose member is a model left its members as dictionaries, and the
    builder then refused the whole list."""
    given: JsonValue = [{"component_type": "Generator", "name": "gas"}]

    converted = workflow_replay._build_conversion(given, list[ComponentId])

    assert converted.is_converted
    assert converted.value == [ComponentId(component_type="Generator", name="gas")]


def test_a_float_default_too_large_for_a_float_is_a_located_refusal() -> None:
    """``float(10**400)`` raises OverflowError, which would leave build_workflow raising
    something other than its documented InvalidWorkflowError."""
    form = WorkflowForm.model_validate(
        {
            "name": "sample",
            "variables": [{"name": "big", "type": "float", "default": 10**400}],
            "steps": [],
        }
    )

    with pytest.raises(InvalidWorkflowError) as refusal:
        workflow_replay.build_workflow(form)

    assert "big" in str(refusal.value.location) or "big" in str(refusal.value)


def _build_with_a_framework_variable() -> Workflow:
    return (
        Workflow("framework-bound")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )


def test_a_network_variable_keeps_its_framework_through_a_replay(
    registered_frameworks: None,
) -> None:
    """The framework is what refuses a network of another framework at run time, and what
    the generated code carries as its annotation, so a replay that drops it rebuilds a
    different graph. The other replay round trips use a plain `NetworkRef` variable, which
    declares none, so none of them reaches this."""
    workflow = _build_with_a_framework_variable()

    assert _replay(workflow) == build_workflow_form(workflow._graph)


def test_a_whole_number_stays_an_integer_where_the_parameter_takes_either() -> None:
    """`Set` takes `bool | int | float | str | None`, so a JSON 20 is a value the annotation
    already holds. Reading it as 20.0 would change the generated code and its hash, while a
    parameter annotated `float` alone must still read 20 as 20.0."""
    assert workflow_replay._build_plain_value(20, int | float, "place") == 20
    assert isinstance(workflow_replay._build_plain_value(20, int | float, "place"), int)
    operand = bool | int | float | str | None
    assert isinstance(workflow_replay._build_plain_value(20, operand, "place"), int)
    assert isinstance(workflow_replay._build_plain_value(20, float, "place"), float)


def test_an_any_annotation_holds_its_json_value_rather_than_raising() -> None:
    """`isinstance` refuses `Any` as its second argument, so the predicate must answer
    before it reaches the call. A step parameter annotated `Any` takes the JSON value."""
    assert workflow_replay._build_plain_value(20, Any, "place") == 20


def test_a_parameterized_union_member_holds_its_json_value() -> None:
    """A generic alias is not a `type`, so the predicate asks its origin instead. Without
    that the list is not held, and the tuple member converts the JSON list to a tuple."""
    built = workflow_replay._build_plain_value(["a", "b"], list[str] | tuple[str, str], "place")

    assert built == ["a", "b"]
    assert isinstance(built, list)


def test_an_annotated_union_is_split_into_its_members() -> None:
    """`Annotated` wraps the union, so a replay that did not strip it first saw one member
    and skipped the conversion of every branch."""
    members = workflow_replay._list_union_members(Annotated[tuple[str, str] | None, "note"])

    assert len(members) == 2


def test_a_framework_on_a_variable_that_names_no_network_is_refused() -> None:
    """`add_network_variable` ignores the declared type and makes a `NetworkRef` variable, so
    without this a form declaring `int` with a framework and no default replayed as a network
    variable. A variable that holds a default is refused by the builder instead, for naming a
    default the network type does not hold, which names the wrong cause."""
    form = build_workflow_form(_build_raise_gas()._graph)
    held = form.variables[2]
    assert held.type == "int"
    held.framework = "pypsa"
    held.default = MISSING

    with pytest.raises(InvalidWorkflowError, match="framework"):
        build_workflow(form)


def test_a_list_of_enum_values_reads_back_as_its_members() -> None:
    """A parameter annotated `list[OnInfeasible]` stores each member as its value, and the
    predicate would otherwise hold the JSON list and leave the strings as they are."""
    built = workflow_replay._build_plain_value(["continue"], list[OnInfeasible], "place")

    assert built == [OnInfeasible.CONTINUE]
    assert isinstance(built[0], OnInfeasible)


def test_a_refused_workflow_name_is_reported_at_the_form_s_name() -> None:
    """`Workflow` validates the name, and that refusal sat outside the translation, so it
    escaped as this package's own error with no place in the form."""
    form = build_workflow_form(_build_raise_gas()._graph)
    form.name = "a name a path cannot carry: /"

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "name"


def test_an_enum_name_two_step_modules_define_is_refused_rather_than_guessed() -> None:
    """A form names a variable's type by its class name alone, so two enums of one name
    cannot be told apart, and binding to whichever signature was read last is a silent
    choice between them. The first half is the detection, the second the refusal."""

    class Mode(StrEnum):
        FIRST = "first"

    class Second(StrEnum):
        SECOND = "second"

    Second.__name__ = "Mode"
    found: dict[str, type] = {}
    workflow_replay._record_step_enum(found, Mode)
    workflow_replay._record_step_enum(found, Second)
    assert found["Mode"] is workflow_replay._AMBIGUOUS

    catalog = workflow_replay._StepCatalog({}, found)
    with pytest.raises(InvalidWorkflowError, match="more than one step module"):
        catalog.get_variable_type("Mode", "variables.0.type")
