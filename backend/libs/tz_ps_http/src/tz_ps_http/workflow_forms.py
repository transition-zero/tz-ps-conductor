from __future__ import annotations

import logging
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from enum import Enum
from typing import Annotated, Any, Final, Literal, assert_never, cast

from pydantic import MISSING, BaseModel, Field, JsonValue
from tz_ps_workflow import (
    All,
    LoopInput,
    LoopItem,
    Not,
    OnLimit,
    Output,
    PassNumber,
    Previous,
    StepDescription,
    StepField,
    StepParameter,
    StepValueKind,
    StepValueType,
    UnknownArgumentError,
    Var,
    Workflow,
    is_utf8,
    list_steps,
)
from tz_ps_workflow import Any as AnyOf
from tz_ps_workflow.graph import (
    Absolute,
    CallStep,
    Comparison,
    ConditionStep,
    Division,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    LoopStep,
    Step,
    StepCall,
    Subtraction,
    Variable,
    WorkflowGraph,
    bind_arguments,
    build_written_fields,
    find_input_name,
    list_step_calls,
)
from tz_ps_workflow.steps import Add, Scale, Set

from tz_ps_conductor import Network
from tz_ps_http.errors import UnconvertibleGraphError

_CHANGE_KEYS: Final[Mapping[type, str]] = {Set: "$set", Add: "$add", Scale: "$scale"}
_FINISH_CHECK_PLACE: Final = "a finished-when test"
NETWORK_PARAMETER_TYPE: Final = "Network"
# A function reads its parameters alone, so each Var in it is a parameter.
_VAR_MARKER: Final = "$var"
_PARAM_MARKER: Final = "$param"

logger = logging.getLogger(__name__)

# Dedupes the log only, per process; tests reset it.
_logged_left_out: set[tuple[str, str]] = set()


class WorkflowVariable(BaseModel):
    name: str
    type: str
    framework: str | MISSING = MISSING
    default: JsonValue | MISSING = MISSING


class WorkflowStepNode(BaseModel):
    kind: Literal["step"]
    id: str
    step: str
    input: JsonValue | MISSING = MISSING
    keywords: dict[str, JsonValue] | MISSING = MISSING


class WorkflowConditionNode(BaseModel):
    kind: Literal["condition"]
    id: str
    condition: JsonValue
    then: list[WorkflowNode]
    otherwise: list[WorkflowNode]


class WorkflowLoopUntilNode(BaseModel):
    kind: Literal["loop_until"]
    id: str
    max_passes: JsonValue
    on_limit: OnLimit
    body: list[WorkflowNode]


class WorkflowForEachNode(BaseModel):
    kind: Literal["for_each"]
    id: str
    start: JsonValue | MISSING = MISSING
    items: JsonValue
    body: list[WorkflowNode]


class WorkflowCallNode(BaseModel):
    kind: Literal["call"]
    id: str
    function: str
    input: JsonValue | MISSING = MISSING
    arguments: dict[str, JsonValue] | MISSING = MISSING


class WorkflowFinishedWhenNode(BaseModel):
    kind: Literal["finished_when"]
    condition: JsonValue
    value: JsonValue


WorkflowNode = Annotated[
    WorkflowStepNode
    | WorkflowConditionNode
    | WorkflowLoopUntilNode
    | WorkflowForEachNode
    | WorkflowCallNode
    | WorkflowFinishedWhenNode,
    Field(discriminator="kind"),
]


class WorkflowFunctionParameter(BaseModel):
    name: str
    type: str
    default: JsonValue | MISSING = MISSING


class WorkflowFunction(BaseModel):
    name: str
    parameters: list[WorkflowFunctionParameter]
    steps: list[WorkflowNode]
    result: JsonValue


class WorkflowForm(BaseModel):
    """``functions`` is absent when the workflow defines none."""

    name: str
    variables: list[WorkflowVariable]
    functions: list[WorkflowFunction] | MISSING = MISSING
    steps: list[WorkflowNode]


class WorkflowStepValueType(BaseModel):
    kind: StepValueKind
    is_nullable: bool
    allowed_values: list[str] | MISSING = MISSING
    items: list[WorkflowStepValueType] | MISSING = MISSING
    fields: list[WorkflowStepField] | MISSING = MISSING


class WorkflowStepField(BaseModel):
    name: str
    type: WorkflowStepValueType


class WorkflowStepParameter(BaseModel):
    name: str
    type: WorkflowStepValueType
    is_required: bool
    is_keyword_only: bool
    default: JsonValue | MISSING = MISSING


class WorkflowStepDescription(BaseModel):
    name: str
    version: int
    label: str | None
    group: str | None
    description: str | None
    package: str
    is_editable: bool
    parameters: list[WorkflowStepParameter]
    output: WorkflowStepValueType


class WorkflowFunctionSignature(BaseModel):
    name: str
    parameters: list[WorkflowStepParameter]
    output: WorkflowStepValueType


def build_function_signatures(workflow: Workflow) -> list[WorkflowFunctionSignature]:
    return [
        WorkflowFunctionSignature(
            name=signature.name,
            parameters=[_build_step_parameter(held) for held in signature.parameters],
            output=_build_step_value_type(signature.output),
        )
        for signature in workflow.list_function_signatures()
    ]


def build_workflow_form(graph: WorkflowGraph, catalog: StepCatalog | None = None) -> WorkflowForm:
    """Raises ``UnconvertibleGraphError`` for a part of the graph that the form cannot hold."""
    node_builder = _NodeBuilder(build_step_catalog() if catalog is None else catalog, graph)
    functions = [node_builder.build_function(function) for function in graph.functions]
    return WorkflowForm(
        name=graph.name,
        variables=[_build_variable(variable) for variable in graph.variables],
        functions=functions or MISSING,
        steps=node_builder.build_block(graph.steps, None),
    )


def build_form_read(reference: object, *, is_in_function: bool) -> JsonValue:
    """What a node reads, as the form writes it where the node stands."""
    return _build_form_value(
        reference, "a read of the workflow", _PARAM_MARKER if is_in_function else _VAR_MARKER
    )


def build_step_descriptions(
    graph: WorkflowGraph, catalog: StepCatalog | None = None
) -> dict[str, WorkflowStepDescription]:
    """The description of each step that the graph calls, by step name, as this server
    installs it."""
    held = build_step_catalog() if catalog is None else catalog
    steps = (held.get_step(call) for call in list_step_calls(graph))
    return {step.name: step for step in steps}


@dataclass(frozen=True)
class StepCatalog:
    """A step whose name two packages announce, or that cannot be described, is not here."""

    steps: Mapping[tuple[str, str], WorkflowStepDescription]

    def list_descriptions(self) -> list[WorkflowStepDescription]:
        return list(self.steps.values())

    def get_step(self, call: StepCall) -> WorkflowStepDescription:
        function = call.function
        found = self.steps.get((function.__module__, function.__name__))
        if found is None:
            raise UnconvertibleGraphError(
                f"the step {call.step_id!r} calls {function.__module__}.{function.__name__}, "
                "which no usable step of this server is"
            )
        return found


def build_step_catalog() -> StepCatalog:
    described = ((step, _as_step_description(step)) for step in list_steps())
    return StepCatalog(
        {
            (step.module, step.function_name): description
            for step, description in described
            if description is not None
        }
    )


@dataclass(frozen=True)
class _NodeBuilder:
    """``var_marker`` is the marker each ``Var`` of the block is written with."""

    catalog: StepCatalog
    graph: WorkflowGraph
    var_marker: str = _VAR_MARKER

    def build_function(self, function: FunctionDefinition) -> WorkflowFunction:
        inside = replace(self, var_marker=_PARAM_MARKER)
        return WorkflowFunction(
            name=function.name,
            parameters=[_build_function_parameter(held) for held in function.parameters],
            steps=inside.build_block(function.steps, _find_first_input(function)),
            result=_build_form_value(
                function.result, f"the result of {function.name!r}", _PARAM_MARKER
            ),
        )

    def build_block(
        self, block: Iterable[Step | FinishCheck], first_input: object
    ) -> list[WorkflowNode]:
        """``first_input`` is what the first step reads when its call names no input."""
        nodes: list[WorkflowNode] = []
        read_by_default = first_input
        for item in block:
            nodes.append(self._build_node(item, read_by_default))
            if not isinstance(item, FinishCheck):
                read_by_default = Output(item.step_id)
        return nodes

    def _build_node(self, item: Step | FinishCheck, read_by_default: object) -> WorkflowNode:
        match item:
            case StepCall():
                return self._build_step_node(item, read_by_default)
            case ConditionStep():
                return self._build_condition_node(item)
            case LoopStep():
                return self._build_loop_until_node(item)
            case ForEachStep():
                return self._build_for_each_node(item, read_by_default)
            case FinishCheck():
                return _build_finished_when_node(item, self.var_marker)
            case CallStep():
                return self._build_call_node(item, read_by_default)
            case _:
                assert_never(item)

    def _build_step_node(self, call: StepCall, read_by_default: object) -> WorkflowStepNode:
        bound = _build_bound_call(call, self.var_marker)
        return WorkflowStepNode(
            kind="step",
            id=call.step_id,
            step=self.catalog.get_step(call).name,
            input=bound.build_input(read_by_default),
            keywords=bound.build_keywords(),
        )

    def _build_condition_node(self, condition: ConditionStep) -> WorkflowConditionNode:
        return WorkflowConditionNode(
            kind="condition",
            id=condition.step_id,
            condition=_build_form_value(
                condition.condition, f"the condition {condition.step_id!r}", self.var_marker
            ),
            then=self.build_block(condition.then, condition.branch_input),
            otherwise=self.build_block(condition.otherwise, condition.branch_input),
        )

    def _build_loop_until_node(self, loop: LoopStep) -> WorkflowLoopUntilNode:
        return WorkflowLoopUntilNode(
            kind="loop_until",
            id=loop.step_id,
            max_passes=_build_form_value(
                loop.max_passes, f"the loop {loop.step_id!r}", self.var_marker
            ),
            on_limit=loop.on_limit,
            body=self.build_block(loop.body, LoopInput()),
        )

    def _build_for_each_node(
        self, loop: ForEachStep, read_by_default: object
    ) -> WorkflowForEachNode:
        place = f"the loop {loop.step_id!r}"
        is_start_by_default = loop.start == read_by_default
        return WorkflowForEachNode(
            kind="for_each",
            id=loop.step_id,
            start=MISSING
            if is_start_by_default
            else _build_form_value(loop.start, place, self.var_marker),
            items=_build_form_value(loop.items, place, self.var_marker),
            body=self.build_block(loop.steps, LoopInput()),
        )

    def _build_call_node(self, call: CallStep, read_by_default: object) -> WorkflowCallNode:
        """The input is left out when the call reads the output above it, or when its function
        takes no network first, as a step node's is."""
        function = self.graph.find_function(call.function_name)
        takes_input = function is not None and _find_first_input(function) is not None
        is_default = call.input == read_by_default and read_by_default is not None
        place = f"the call {call.step_id!r}"
        arguments = {
            name: _build_form_value(value, place, self.var_marker) for name, value in call.arguments
        }
        return WorkflowCallNode(
            kind="call",
            id=call.step_id,
            function=call.function_name,
            input=MISSING
            if not takes_input or is_default or call.input is None
            else _build_form_value(call.input, place, self.var_marker),
            arguments=arguments or MISSING,
        )


def _find_first_input(function: FunctionDefinition) -> Var | None:
    first = function.parameters[0] if function.parameters else None
    return Var(first.name) if first is not None and first.value_type is Network else None


def _build_function_parameter(parameter: Variable) -> WorkflowFunctionParameter:
    is_network = parameter.value_type is Network
    place = f"the default of the parameter {parameter.name!r}"
    return WorkflowFunctionParameter(
        name=parameter.name,
        type=NETWORK_PARAMETER_TYPE if is_network else parameter.value_type.__name__,
        default=_build_form_value(parameter.default, place, _PARAM_MARKER)
        if parameter.has_default
        else MISSING,
    )


@dataclass(frozen=True)
class _BoundCall:
    """``input_name`` names the parameter through which the step reads the step before it,
    when the step has one."""

    call: StepCall
    input_name: str | None
    arguments: Mapping[str, object]
    var_marker: str

    def build_input(self, read_by_default: object) -> JsonValue | MISSING:
        if self.input_name is None or self.input_name not in self.arguments:
            return MISSING
        given = self.arguments[self.input_name]
        # Nothing is read by default before the first step, and a None input is a plain value.
        if read_by_default is not None and given == read_by_default:
            return MISSING
        place = self.call.build_argument_place(self.input_name)
        return _build_form_value(given, place, self.var_marker)

    def build_keywords(self) -> dict[str, JsonValue] | MISSING:
        keywords = {
            name: _build_form_value(value, self.call.build_argument_place(name), self.var_marker)
            for name, value in self.arguments.items()
            if name != self.input_name
        }
        return keywords or MISSING


def _build_bound_call(call: StepCall, var_marker: str) -> _BoundCall:
    try:
        arguments = bind_arguments(call)
    except UnknownArgumentError as error:
        raise UnconvertibleGraphError(str(error)) from error
    return _BoundCall(call, find_input_name(call.function), arguments, var_marker)


def _build_finished_when_node(check: FinishCheck, var_marker: str) -> WorkflowFinishedWhenNode:
    return WorkflowFinishedWhenNode(
        kind="finished_when",
        condition=_build_form_value(check.condition, _FINISH_CHECK_PLACE, var_marker),
        value=_build_form_value(check.value, _FINISH_CHECK_PLACE, var_marker),
    )


def _build_variable(variable: Variable) -> WorkflowVariable:
    place = f"the default of the variable {variable.name!r}"
    return WorkflowVariable(
        name=variable.name,
        type=variable.value_type.__name__,
        framework=MISSING if variable.framework is None else variable.framework,
        default=_build_form_value(variable.default, place, _VAR_MARKER)
        if variable.has_default
        else MISSING,
    )


def _as_step_description(step: StepDescription) -> WorkflowStepDescription | None:
    # A step package can hold anything, and one step must not fail the catalog or a run graph.
    try:
        description = _build_step_description(step)
        description.model_dump_json()
    except Exception:
        if (step.module, step.function_name) not in _logged_left_out:
            _logged_left_out.add((step.module, step.function_name))
            logger.exception(
                "leaving out the step %r of %r, which cannot be described",
                step.name,
                step.package,
            )
        return None
    return description


def _build_step_description(step: StepDescription) -> WorkflowStepDescription:
    return WorkflowStepDescription(
        name=step.name,
        version=step.version,
        label=_as_utf8_text(step.label),
        group=_as_utf8_text(step.group),
        description=_as_utf8_text(step.description),
        package=step.package,
        is_editable=step.is_editable,
        parameters=[_build_step_parameter(held) for held in step.parameters],
        output=_build_step_value_type(step.output),
    )


def _as_utf8_text(text: str | None) -> str | None:
    return text if text is None or is_utf8(text) else None


def _build_step_parameter(parameter: StepParameter) -> WorkflowStepParameter:
    return WorkflowStepParameter(
        name=parameter.name,
        type=_build_step_value_type(parameter.type),
        is_required=parameter.is_required,
        is_keyword_only=parameter.is_keyword_only,
        default=cast(JsonValue, parameter.default) if parameter.has_default else MISSING,
    )


def _build_step_value_type(value_type: StepValueType) -> WorkflowStepValueType:
    return WorkflowStepValueType(
        kind=value_type.kind,
        is_nullable=value_type.is_nullable,
        allowed_values=_build_or_missing(value_type.allowed_values, list),
        items=_build_or_missing(value_type.items, _build_step_value_types),
        fields=_build_or_missing(value_type.fields, _build_step_fields),
    )


def _build_step_value_types(items: tuple[StepValueType, ...]) -> list[WorkflowStepValueType]:
    return [_build_step_value_type(held) for held in items]


def _build_step_fields(fields: tuple[StepField, ...]) -> list[WorkflowStepField]:
    return [
        WorkflowStepField(name=held.name, type=_build_step_value_type(held.type)) for held in fields
    ]


def _build_or_missing[Held, Built](
    held: Held | None, build: Callable[[Held], Built]
) -> Built | MISSING:
    return MISSING if held is None else build(held)


def _build_form_value(value: object, place: str, var_marker: str) -> JsonValue:
    match value:
        case Var() | Output() | LoopInput() | LoopItem():
            return _build_reference(value, var_marker)
        case PassNumber():
            return {"$pass_number": {}}
        case Previous():
            return {"$previous": _build_reference(value.reference, var_marker)}
        case Subtraction() | Division() | Absolute():
            return _build_arithmetic(value, place, var_marker)
        case Set() | Add() | Scale():
            return {_CHANGE_KEYS[type(value)]: _build_form_value(value.value, place, var_marker)}
        case Comparison() | All() | AnyOf() | Not():
            return _build_condition(value, place, var_marker)
        case _:
            return _build_plain_value(value, place, var_marker)


def _build_reference(reference: Var | Output | LoopInput | LoopItem, var_marker: str) -> JsonValue:
    match reference:
        case Var():
            return {var_marker: reference.name}
        case Output():
            return {"$output": reference.step_id, "attributes": list(reference.attributes)}
        case LoopInput():
            return {"$loop_input": {}}
        case LoopItem():
            return {"$loop_item": {}}


def _build_arithmetic(
    arithmetic: Subtraction | Division | Absolute, place: str, var_marker: str
) -> JsonValue:
    match arithmetic:
        case Subtraction():
            return {"$subtract": _build_operands(arithmetic, place, var_marker)}
        case Division():
            return {"$divide": _build_operands(arithmetic, place, var_marker)}
        case Absolute():
            return {"$abs": _build_form_value(arithmetic.value, place, var_marker)}


def _build_operands(arithmetic: Subtraction | Division, place: str, var_marker: str) -> JsonValue:
    return [
        _build_form_value(side, place, var_marker) for side in (arithmetic.left, arithmetic.right)
    ]


def _build_condition(
    condition: Comparison | All | AnyOf | Not, place: str, var_marker: str
) -> JsonValue:
    match condition:
        case Comparison():
            return {"$compare": _build_comparison(condition, place, var_marker)}
        case All():
            return {
                "$all": [
                    _build_form_value(joined, place, var_marker) for joined in condition.conditions
                ]
            }
        case AnyOf():
            return {
                "$any": [
                    _build_form_value(joined, place, var_marker) for joined in condition.conditions
                ]
            }
        case Not():
            return {"$not": _build_form_value(condition.condition, place, var_marker)}


def _build_comparison(comparison: Comparison, place: str, var_marker: str) -> JsonValue:
    return {
        "left": _build_form_value(comparison.left, place, var_marker),
        "operator": comparison.operator,
        "right": _build_form_value(comparison.right, place, var_marker),
    }


def _build_plain_value(value: object, place: str, var_marker: str) -> JsonValue:
    match value:
        # Before str and int, which a StrEnum or an IntEnum member also is.
        case Enum():
            return _build_plain_value(value.value, place, var_marker)
        case BaseModel():
            return _build_object(build_written_fields(value), place, var_marker)
        case dict():
            return _build_object(value, place, var_marker)
        case list() | tuple():
            return [_build_form_value(member, place, var_marker) for member in value]
        case None | bool() | int() | float() | str():
            return value
        case _:
            raise UnconvertibleGraphError(
                f"{place} holds {value!r}, which the JSON form cannot hold"
            )


def _build_object(entries: Mapping[Any, object], place: str, var_marker: str) -> JsonValue:
    return {
        _validate_key(key, place): _build_form_value(entry, place, var_marker)
        for key, entry in entries.items()
    }


def _validate_key(key: object, place: str) -> str:
    # Not isinstance: a StrEnum member key would read back as a plain text.
    if type(key) is not str:
        raise UnconvertibleGraphError(
            f"{place} holds the dict key {key!r}, and a key of the JSON form is a str"
        )
    return key
