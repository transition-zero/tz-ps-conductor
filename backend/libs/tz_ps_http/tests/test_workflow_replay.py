"""The write direction of the JSON form: a document replayed as builder calls.

The round trip is the subject. A form is built from a workflow, replayed, and the form of
the replayed workflow compared with the first: anything the replay drops or changes shows
as a difference.
"""

from __future__ import annotations

import ast
import inspect
import re
from collections.abc import Sequence
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, Final, get_args

import pytest
from pydantic import MISSING, BaseModel, Field, JsonValue, ValidationError
from tz_ps_http import workflow_forms, workflow_replay
from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.workflow_forms import WorkflowForm, WorkflowStepNode, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_testing.workflow_runs import WIND_MW, build_ten_years_workflow
from tz_ps_testing.workflow_steps import (
    Dispatch,
    Fuel,
    Stage,
    calculate_component_count,
    get_fuel,
    get_fuel_or_dispatch,
    get_stage,
    list_stages,
    read_objective,
    remove_components,
)
from tz_ps_workflow import (
    All,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    LoopItem,
    Not,
    Output,
    PassNumber,
    Previous,
    Var,
    Workflow,
)
from tz_ps_workflow import Any as AnyOf
from tz_ps_workflow.graph import (
    Comparison,
    ConditionStep,
    LoopStep,
    StepCall,
    iterate_graph_steps,
)
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    Set,
    calculate,
    check_predicate,
    list_years,
    load,
    save,
    slice_year,
    solve,
    update_component,
    update_constraint,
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


def _build_loop_arithmetic() -> Workflow:
    """A loop test that reads the pass number, the pass before and their arithmetic, so the
    form writes `$pass_number`, `$previous`, `$subtract`, `$divide` and `$abs`."""
    wind = Output("wind-mw")
    return (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("tolerance", float, default=0.01)
        .add_step("load", load, Var("base"))
        .add_loop_until(
            "cut-loop",
            max_passes=4,
            body=(
                LoopBody()
                .add_step("solve", solve)
                .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
                .set_finished_when(
                    All(
                        abs(wind - Previous(wind)) / Previous(wind) < Var("tolerance"),
                        PassNumber() > 1,
                    ),
                    value=Output("solve").network,
                )
                .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
            ),
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_enum_variable() -> Workflow:
    """A variable of an Enum a step module defines, compared with one of its members: the
    form writes the member as its value, and the comparison carries no annotation."""
    return (
        Workflow("hold-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("policy", OnInfeasible, default=OnInfeasible.CONTINUE)
        .add_step("load", load, Var("base"))
        .add_condition(
            "is-continue",
            Equal(Var("policy"), OnInfeasible.CONTINUE),
            then=Branch().add_step(
                "set", update_component, component_type="Generator", name="gas", p_max_pu=Set(1.0)
            ),
            otherwise=Branch().add_step(
                "scale", update_component, component_type="Generator", name="gas", p_nom=Scale(0.5)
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


def _build_for_each_with_the_start_by_default() -> Workflow:
    """A loop over a list whose first pass reads the step before it, so the form leaves the
    start out and the replay must put the same one back."""
    return (
        Workflow("years-by-default")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years, Output("load"))
        .add_step("load-again", load, Var("base"))
        .add_for_each(
            "years",
            items=Output("years-of-base"),
            body=LoopBody().add_step("cut-year", slice_year, LoopInput(), year=LoopItem()),
        )
    )


@pytest.mark.parametrize(
    "build",
    [
        _build_raise_gas,
        _build_every_marker,
        _build_loop_arithmetic,
        _build_enum_variable,
        build_ten_years_workflow,
        _build_for_each_with_the_start_by_default,
    ],
    ids=[
        "raise-gas",
        "every-marker",
        "loop-arithmetic",
        "enum-variable",
        "ten-years",
        "for-each-start-by-default",
    ],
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
    """The markers are read from `workflow_forms`'s own source rather than from a sample
    workflow, so a marker no sample reaches is caught too."""
    written = _list_written_markers()

    assert written - _list_replayed_markers() == set()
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


@pytest.mark.inspects_code
def test_the_replay_knows_every_node_kind_the_form_can_write() -> None:
    """The kinds are read from the form's own discriminated union, so a node kind added
    there fails this test by name until the replay dispatches on it."""
    written = {
        get_args(node.model_fields["kind"].annotation)[0] for node in get_args(_read_node_union())
    }

    assert written - _list_replayed_kinds() == set()
    assert written, "no node kind was found in the union, so this test proves nothing"


def _read_node_union() -> Any:
    """``WorkflowNode`` is the union, under the ``Annotated`` wrapper that carries its
    discriminator."""
    return get_args(workflow_forms.WorkflowNode)[0]


def _list_replayed_kinds() -> set[str]:
    """The kind of each node class the replay names in a match statement. Read from the
    module rather than from one function, so a rename of the dispatch does not hide a kind
    nothing handles."""
    source = Path(inspect.getfile(workflow_replay)).read_text(encoding="utf-8")
    named = {
        pattern.cls.id
        for pattern in ast.walk(ast.parse(source))
        if isinstance(pattern, ast.MatchClass) and isinstance(pattern.cls, ast.Name)
    }
    models = [_find_node_model(name) for name in named]
    return {
        get_args(held.model_fields["kind"].annotation)[0] for held in models if held is not None
    }


def _find_node_model(name: str) -> Any:
    """The node model of this name, or None for any other class the replay matches on."""
    held = getattr(workflow_forms, name, None)
    if not isinstance(held, type) or not issubclass(held, BaseModel):
        return None
    return held if "kind" in held.model_fields else None


def _list_replayed_markers() -> set[str]:
    """Every marker the replay's own ``match`` has a ``case`` for.

    Read from the dispatch, not from a set kept beside it: a set would let a marker the
    form writes pass this guard with no ``case``, and leave it to fail at run time with
    "this server does not know the marker".
    """
    source = Path(inspect.getfile(workflow_replay)).read_text(encoding="utf-8")
    dispatch = next(
        node
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.FunctionDef) and node.name == "_build_marked_value"
    )
    return {
        pattern.value.value
        for node in ast.walk(dispatch)
        if isinstance(node, ast.MatchValue)
        for pattern in [node]
        if isinstance(pattern.value, ast.Constant) and isinstance(pattern.value.value, str)
    }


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
    """A generic alias is not a `type`, so the predicate asks its origin instead."""
    built = workflow_replay._build_plain_value(["a", "b"], list[str] | tuple[str, str], "place")

    assert built == ["a", "b"]
    assert isinstance(built, list)


def test_an_annotated_union_is_split_into_its_members() -> None:
    """`Annotated` wraps the union, so the members are read from under it."""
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
    """`Workflow` validates the name, so its refusal must come back with a place in the
    form rather than as this package's own error."""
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

    catalog = workflow_replay._StepCatalog({}, found, {}, {})
    with pytest.raises(InvalidWorkflowError, match="more than one step module"):
        catalog.get_variable_type("Mode", "variables.0.type")


def _find_condition(workflow: Workflow, step_id: str) -> Any:
    return next(step for step in workflow._graph.steps if step.step_id == step_id)


def test_a_comparison_operator_this_server_does_not_know_is_refused() -> None:
    """The generator writes the operator into the module's text, so a string the document
    chose would put code into a stored workflow. #817 says the HTTP API runs no code the
    caller sends."""
    form = build_workflow_form(_build_every_marker()._graph)
    condition = form.steps[1]
    assert isinstance(condition, workflow_forms.WorkflowConditionNode)
    condition.condition = {
        "$compare": {
            "left": {"$var": "cut"},
            "operator": "< 1 or print('INJECTED') or 0 <",
            "right": 1.0,
        }
    }

    with pytest.raises(InvalidWorkflowError, match="comparison operator") as refusal:
        build_workflow(form)

    assert refusal.value.location == "steps.1.condition"


def test_a_whole_number_in_a_change_becomes_the_float_its_operand_takes() -> None:
    """A JavaScript client writes 2.0 as 2. `Scale(2)` generates `Scale(2)`, so an unchanged
    workflow would store a new hash."""
    form = build_workflow_form(_build_every_marker()._graph)
    condition = form.steps[1]
    assert isinstance(condition, workflow_forms.WorkflowConditionNode)
    node = condition.otherwise[0]
    assert isinstance(node, WorkflowStepNode)
    node.keywords = {**dict(node.keywords), "p_nom": {"$scale": 2}}  # type: ignore[arg-type]

    replayed = build_workflow(form)

    scaled = dict(_find_call(_find_condition(replayed, "is-gas").otherwise, "scale").keywords)
    assert scaled["p_nom"] == Scale(2.0)
    assert isinstance(scaled["p_nom"].value, float)


def test_an_under_filled_joined_condition_is_refused_at_its_place() -> None:
    """`All(...)` joins two conditions or more, and its own refusal belongs to the place in
    the form, as a builder call's does."""
    form = build_workflow_form(_build_every_marker()._graph)
    condition = form.steps[1]
    assert isinstance(condition, workflow_forms.WorkflowConditionNode)
    condition.condition = {"$all": [{"$var": "is_short"}]}

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "steps.1.condition"


def test_a_key_beside_the_output_marker_is_refused_rather_than_dropped() -> None:
    form = build_workflow_form(_build_raise_gas()._graph)
    _get_step_node(form, 0).input = {"$output": "load", "attributes": ["a"], "extra": 1}

    with pytest.raises(InvalidWorkflowError, match="neither"):
        build_workflow(form)


def test_a_key_beside_the_three_of_a_comparison_is_refused() -> None:
    form = build_workflow_form(_build_every_marker()._graph)
    condition = form.steps[1]
    assert isinstance(condition, workflow_forms.WorkflowConditionNode)
    condition.condition = {
        "$compare": {"left": {"$var": "cut"}, "operator": "<", "right": 1.0, "junk": 1}
    }

    with pytest.raises(InvalidWorkflowError, match="nothing else"):
        build_workflow(form)


def test_a_dict_of_enum_values_reads_back_as_its_members() -> None:
    """The form writes each member as its value, and a dict holding them needs the same
    conversion a list of them does."""
    converted = workflow_replay._build_conversion({"policy": "continue"}, dict[str, OnInfeasible])

    assert converted.is_converted
    assert converted.value == {"policy": OnInfeasible.CONTINUE}
    assert not workflow_replay._holds_the_value(dict[str, OnInfeasible], {"policy": "continue"})


def test_an_enum_member_compared_with_a_variable_reads_back_as_the_member() -> None:
    """A comparison carries no annotation, and a plain Enum compares equal to neither its
    own value nor another member, so the replayed condition would not hold."""
    form = build_workflow_form(_build_enum_variable()._graph)

    replayed = build_workflow(form)

    condition = _find_condition(replayed, "is-continue").condition
    assert condition.right is OnInfeasible.CONTINUE


_NESTING_PYDANTIC_REFUSES: Final = 512
"""Deeper than Pydantic's limit for a recursive ``JsonValue`` on any platform."""


def _form_nested(document: dict[str, Any], depth: int) -> WorkflowForm | None:
    nested: JsonValue = {"$var": "is_short"}
    for _ in range(depth):
        nested = {"$not": nested}
    document["steps"][1]["condition"] = nested
    try:
        return WorkflowForm.model_validate(document)
    except ValidationError as refusal:
        if refusal.errors()[0]["type"] != "recursion_depth_exceeded":
            raise
        return None


def _deepest_form_the_model_takes() -> WorkflowForm:
    """Pydantic's nesting limit depends on the platform: Windows refuses past about 99
    levels, macOS and Linux past about 252. So the test searches for it."""
    document = build_workflow_form(_build_every_marker()._graph).model_dump(mode="json")
    taken, refused = 0, _NESTING_PYDANTIC_REFUSES
    assert _form_nested(document, refused) is None
    while refused - taken > 1:
        depth = (taken + refused) // 2
        if _form_nested(document, depth) is None:
            refused = depth
        else:
            taken = depth
    form = _form_nested(document, taken)
    assert form is not None
    return form


def test_a_document_nested_as_deep_as_the_form_takes_is_built_or_refused_at_its_place() -> None:
    """The nesting goes in through the model, as a request's does. On macOS and Linux the
    builder's copy of it raises ``RecursionError``, which must become a refusal at its
    place, not a bare error. On Windows the model refuses before that depth, and the
    workflow builds."""
    form = _deepest_form_the_model_takes()

    try:
        build_workflow(form)
    except InvalidWorkflowError as refusal:
        assert str(refusal.location).startswith("steps.1")


def test_a_refusal_inside_a_branch_is_located_at_the_node_the_builder_refused() -> None:
    """Decision 7 locates a refusal at the node whose builder call raised it, and the
    builder checks a branch when the condition attaches it: the variables a branch step
    reads belong to the workflow, which a loose ``Branch`` does not hold. So a refusal
    inside a branch names the condition, not the step inside it."""
    form = build_workflow_form(_build_every_marker()._graph)
    condition = form.steps[1]
    assert isinstance(condition, workflow_forms.WorkflowConditionNode)
    node = condition.then[0]
    assert isinstance(node, WorkflowStepNode)
    node.keywords = {**dict(node.keywords), "name": {"$var": "absent"}}  # type: ignore[arg-type]

    with pytest.raises(InvalidWorkflowError) as refusal:
        build_workflow(form)

    assert refusal.value.location == "steps.1"


def _build_step_output_comparisons() -> Workflow:
    """Two plain operands compared with what a step answers, not with a variable: an Enum
    member against ``testing.get_fuel``, and a number against ``workflow.calculate``."""
    return (
        Workflow("fuel-and-wind")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("fuel", get_fuel, Output("load"), generator="gas")
        .add_step("wind-mw", calculate, Output("load"), expression=WIND_MW)
        .add_condition(
            "is-coal",
            All(Equal(Output("fuel"), Fuel.COAL), Output("wind-mw") < 1000.0),
            then=Branch().add_step(
                "set",
                update_component,
                Output("load"),
                component_type="Generator",
                name="gas",
                p_max_pu=Set(1.0),
            ),
            otherwise=Branch().add_step(
                "scale",
                update_component,
                Output("load"),
                component_type="Generator",
                name="gas",
                p_nom=Scale(0.5),
            ),
        )
    )


def test_an_enum_member_compared_with_a_step_output_reads_back_as_the_member() -> None:
    """The form writes the member as its value, and a plain Enum compares equal to neither
    its value nor another member, so the builder refuses the string: a valid workflow would
    read back and then fail to save."""
    replayed = build_workflow(build_workflow_form(_build_step_output_comparisons()._graph))

    condition = _find_condition(replayed, "is-coal").condition
    assert condition.conditions[0].right is Fuel.COAL


def test_a_whole_number_compared_with_a_float_output_reads_back_as_a_float() -> None:
    """A client writes 1000 for 1000.0, and the step answers a float. Kept as an integer,
    the generated code reads ``< 1000`` and an unchanged save writes a new hash."""
    document = build_workflow_form(_build_step_output_comparisons()._graph).model_dump(mode="json")
    held = document["steps"][3]["condition"]["$all"][1]["$compare"]
    assert held["right"] == 1000.0
    held["right"] = 1000

    replayed = build_workflow(WorkflowForm.model_validate(document))

    right = _find_condition(replayed, "is-coal").condition.conditions[1].right
    assert isinstance(right, float)
    assert right == 1000.0


def test_a_step_output_comparison_round_trips() -> None:
    assert _replay(_build_step_output_comparisons()) == build_workflow_form(
        _build_step_output_comparisons()._graph
    )


def _build_variadic_step() -> Workflow:
    """``testing.remove_components`` takes its names through a ``*`` parameter, so every
    argument after its input goes by position and the form writes no input for it."""
    return (
        Workflow("retire-coal")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("retire", remove_components, Output("load"), "Generator", "coal-1")
    )


def test_a_variadic_step_whose_input_is_the_step_before_it_round_trips() -> None:
    """The input equals what the step before it answers, so the form leaves it out. Python
    cannot bind the names by position and leave the first parameter unbound, so ``add_step``
    adds nothing for this step and the replay passes the block's own answer itself."""
    workflow = _build_variadic_step()
    form = build_workflow_form(workflow._graph)
    assert _get_step_node(form, 1).input is MISSING

    assert _replay(workflow) == form
    rebuilt = _find_call(build_workflow(form)._graph.steps, "retire")
    assert rebuilt.arguments[0] == Output("load")


def test_a_whole_number_a_float_cannot_hold_is_left_as_an_integer() -> None:
    """``float(2**53 + 1)`` is a different number, and Python compares an int with a float
    exactly, so converting one could flip a comparison."""
    given = 2**53 + 1

    assert workflow_replay._build_plain_value(given, float, "place") == given
    assert isinstance(workflow_replay._build_plain_value(given, float, "place"), int)
    assert isinstance(workflow_replay._build_plain_value(2**53, float, "place"), float)


def test_a_union_member_does_not_hold_a_list_whose_members_it_would_convert() -> None:
    """``list[str]`` holds a JSON list by its container alone, so without the whole value
    the dicts reach the builder unconverted and it refuses both members."""
    given: JsonValue = [{"component_type": "Generator", "name": "gas"}]

    built = workflow_replay._build_plain_value(given, list[str] | list[ComponentId], "place")

    assert built == [ComponentId(component_type="Generator", name="gas")]


def test_a_step_enum_named_as_a_built_in_type_does_not_take_that_name(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A form names a variable's type by its class name, so an Enum a step module calls
    ``int`` would otherwise decide what every form means by ``int``."""

    class Shadow(StrEnum):
        FIRST = "first"

    Shadow.__name__ = "int"
    monkeypatch.setattr(workflow_replay, "_list_step_enums", lambda modules: {"int": Shadow})

    catalog = workflow_replay._StepCatalog.build()

    assert catalog.get_variable_type("int", "variables.0.type") is int


def _build_settled(carried: str) -> Workflow:
    """``settle`` carries what the step or the variable called ``carried`` gives."""
    test = LoopBody().set_finished_when(PassNumber() >= 2, value=LoopInput())
    workflow = (
        Workflow("settle-a-value")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years, Output("load"))
        .add_step("stages", list_stages, Output("load"))
        .add_step("number", calculate, Output("load"), expression=WIND_MW)
        .add_step("count", calculate_component_count, Output("load"), component_type="Generator")
        .add_step("objective", read_objective, Output("number"), amount=1.0)
        .add_step("stage", get_stage, Output("load"), generator="gas")
        .add_step("fuel", get_fuel_or_dispatch, Output("load"), generator="gas")
    )
    start = Var(carried) if carried == "is_gas" else Output(carried)
    settle = LoopBody().add_loop_until("settle", max_passes=3, body=test)
    return workflow.add_for_each("each", items=Output("years-of-base"), body=settle, start=start)


def _form_with_stop_value(carried: str, value: JsonValue) -> WorkflowForm:
    document = build_workflow_form(_build_settled(carried)._graph).model_dump()
    document["steps"][-1]["body"][0]["body"][0]["value"] = value
    return WorkflowForm.model_validate(document)


def _get_stop_value(workflow: Workflow) -> object:
    [loop] = [step for step in iterate_graph_steps(workflow._graph) if isinstance(step, LoopStep)]
    [check] = loop.finish_checks
    return check.value


@pytest.mark.parametrize(
    ("carried", "value", "expected"),
    [
        pytest.param("number", 1, 1, id="int-in-a-float"),
        pytest.param("number", 1.0, 1.0, id="float-in-a-float"),
        pytest.param("count", 1, 1, id="int-in-an-int"),
        pytest.param("is_gas", True, True, id="bool"),
        pytest.param("objective", None, None, id="null-in-a-nullable-float"),
        pytest.param("objective", 1, 1, id="int-in-a-nullable-float"),
        pytest.param("stage", "final", Stage.FINAL, id="enum"),
        pytest.param("fuel", "oil", Dispatch.OIL, id="one-enum-of-a-union"),
    ],
)
def test_a_stop_value_that_the_builder_takes_keeps_its_type(
    carried: str, value: JsonValue, expected: object
) -> None:
    built = _get_stop_value(build_workflow(_form_with_stop_value(carried, value)))

    assert (type(built), built) == (type(expected), expected)


@pytest.mark.parametrize(
    ("carried", "value", "message"),
    [
        pytest.param("number", True, "holds True, which is not float", id="bool-in-a-float"),
        pytest.param("number", None, "holds None, which is not float", id="null-in-a-float"),
        pytest.param("is_gas", 1, "holds 1, which is not bool", id="int-in-a-bool"),
        pytest.param("count", 1.5, "holds 1.5, which is not int", id="float-in-an-int"),
        pytest.param("stage", "late", "holds 'late', which is not Stage", id="no-such-member"),
        pytest.param("fuel", "gas", "could be read as more than one of", id="ambiguous-union"),
    ],
)
def test_a_stop_value_of_another_type_is_refused(
    carried: str, value: JsonValue, message: str
) -> None:
    with pytest.raises(InvalidWorkflowError, match=re.escape(message)) as refused:
        build_workflow(_form_with_stop_value(carried, value))

    assert refused.value.step_id == "settle"


def _build_scoped_reads() -> Workflow:
    """``outer`` carries a ``Stage``. ``tags`` names ``$loop_input`` as its start below another
    step, so its form holds the start, and its items are stages too."""
    inner = LoopBody().set_finished_when(
        Comparison(LoopInput(), "==", Stage.FINAL), value=Stage.FINAL
    )
    same = (
        LoopBody()
        .add_loop_until("inner", max_passes=3, body=inner)
        .add_condition(
            "is-item", Comparison(LoopItem(), "==", Stage.DRAFT), then=Branch(), otherwise=Branch()
        )
    )
    outer = (
        LoopBody()
        .set_finished_when(Comparison(Stage.FINAL, "==", LoopInput()), value=LoopInput())
        .add_step("again", load, Var("base"))
        .add_step("stages", list_stages)
        .add_for_each("tags", items=Output("stages"), body=same, start=LoopInput())
        .add_condition(
            "is-tagged",
            Comparison(Output("tags"), "==", Stage.FINAL),
            then=Branch(),
            otherwise=Branch(),
        )
    )
    return (
        Workflow("read-in-scope")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_loop_until("outer", max_passes=3, body=outer)
    )


def _list_tests(workflow: Workflow) -> list[str]:
    """Each condition and each stop value, as text that tells ``1`` from ``1.0`` and a member of
    an enum from its value."""
    tests: list[str] = []
    for step in iterate_graph_steps(workflow._graph):
        if isinstance(step, ConditionStep):
            tests.append(repr(step.condition))
        if isinstance(step, LoopStep):
            tests += [repr(check) for check in step.finish_checks]
    return tests


def test_a_read_of_the_loop_around_it_gives_its_type_to_the_value_beside_it() -> None:
    workflow = _build_scoped_reads()

    replayed = build_workflow(build_workflow_form(workflow._graph))

    assert _list_tests(replayed) == _list_tests(workflow)


def test_a_start_is_read_in_the_loop_around_its_own_loop() -> None:
    """Each item of ``outer`` is a stage, and ``inner`` starts from it and takes years."""
    inner = LoopBody().add_condition(
        "is-year", Comparison(LoopItem(), "==", 2030), then=Branch(), otherwise=Branch()
    )
    is_final = Comparison(Output("inner"), "==", Stage.FINAL)
    outer = (
        LoopBody()
        .add_step("again", load, Var("base"))
        .add_step("years", list_years)
        .add_for_each("inner", items=Output("years"), body=inner, start=LoopItem())
        .add_condition("is-final", is_final, then=Branch(), otherwise=Branch())
    )
    workflow = (
        Workflow("start-from-an-item")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("stages", list_stages)
        .add_step("stage", get_stage, Output("load"), generator="gas")
        .add_for_each("outer", items=Output("stages"), body=outer)
    )

    replayed = build_workflow(build_workflow_form(workflow._graph))

    assert _list_tests(replayed) == _list_tests(workflow)


def test_an_if_gives_the_type_that_a_loop_read_and_a_step_both_give() -> None:
    again = LoopBody().add_condition("same", Var("is_gas"), then=Branch(), otherwise=Branch())
    then = Branch().add_for_each("tags", items=Output("stages"), body=again, start=LoopInput())
    is_final = Comparison(Output("either"), "==", Stage.FINAL)
    body = (
        LoopBody()
        .set_finished_when(PassNumber() >= 2, value=LoopInput())
        .add_step("again", load, Var("base"))
        .add_step("stages", list_stages)
        .add_step("tag", get_stage, Output("again"), generator="gas")
        .add_condition("either", Var("is_gas"), then=then, otherwise=Branch())
        .add_condition("is-final", is_final, then=Branch(), otherwise=Branch())
    )
    workflow = (
        Workflow("tag-either-way")
        .add_network_variable("base", framework="pypsa")
        .add_variable("is_gas", bool, default=True)
        .add_step("load", load, Var("base"))
        .add_step("stage", get_stage, generator="gas")
        .add_loop_until("outer", max_passes=3, body=body)
    )

    replayed = build_workflow(build_workflow_form(workflow._graph))

    assert _list_tests(replayed) == _list_tests(workflow)


def test_a_whole_number_beside_a_read_of_its_loop_stays_an_integer() -> None:
    """The builder takes an ``int`` where each loop here carries a ``float``."""
    settle = LoopBody().set_finished_when(LoopInput() > 1, value=2)
    inner = LoopBody().add_loop_until("settle", max_passes=3, body=settle)
    outer = (
        LoopBody()
        .add_step("again", load, Var("base"))
        .add_step("years", list_years)
        .add_for_each("inner", items=Output("years"), body=inner, start=LoopInput())
        .add_condition("is-three", Output("inner") > 3, then=Branch(), otherwise=Branch())
        .add_condition("is-four", Output("is-three") > 4, then=Branch(), otherwise=Branch())
    )
    workflow = (
        Workflow("count-in-floats")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years)
        .add_step("number", calculate, Output("load"), expression=WIND_MW)
        .add_for_each("outer", items=Output("years-of-base"), body=outer)
    )

    replayed = build_workflow(build_workflow_form(workflow._graph))

    assert _list_tests(replayed) == _list_tests(workflow)
