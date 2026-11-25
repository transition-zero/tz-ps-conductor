from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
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
# True while the nodes of a function are built: a function reads its parameters alone, so
# each Var in it is a parameter, which the form writes as $param.
_IS_IN_FUNCTION: Final[ContextVar[bool]] = ContextVar("is_in_function", default=False)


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
    """``id`` and ``name`` are the same text."""

    id: str
    name: str
    parameters: list[WorkflowFunctionParameter]
    steps: list[WorkflowNode]
    result: JsonValue


class WorkflowForm(BaseModel):
    name: str
    variables: list[WorkflowVariable]
    functions: list[WorkflowFunction] | MISSING = MISSING
    steps: list[WorkflowNode]


class WorkflowStepValueType(BaseModel):
    kind: StepValueKind
    is_optional: bool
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


def build_workflow_form(graph: WorkflowGraph) -> WorkflowForm:
    """Raises ``UnconvertibleGraphError`` for a part of the graph that the form cannot hold."""
    node_builder = _NodeBuilder(_build_step_catalog(), graph)
    functions = [node_builder.build_function(function) for function in graph.functions]
    return WorkflowForm(
        name=graph.name,
        variables=[_build_variable(variable) for variable in graph.variables],
        functions=functions or MISSING,
        steps=node_builder.build_block(graph.steps, None),
    )


def build_step_descriptions(graph: WorkflowGraph) -> dict[str, WorkflowStepDescription]:
    """The description of each step that the graph calls, by step name, as this server
    installs it."""
    catalog = _build_step_catalog()
    steps = (catalog.get_step(call) for call in list_step_calls(graph))
    return {step.name: build_step_description(step) for step in steps}


@dataclass(frozen=True)
class _StepCatalog:
    steps: Mapping[tuple[str, str], StepDescription]

    def get_step(self, call: StepCall) -> StepDescription:
        """A step whose name two packages announce is not usable, so it is not here."""
        function = call.function
        found = self.steps.get((function.__module__, function.__name__))
        if found is None:
            raise UnconvertibleGraphError(
                f"the step {call.step_id!r} calls {function.__module__}.{function.__name__}, "
                "which no usable step of this server is"
            )
        return found


def _build_step_catalog() -> _StepCatalog:
    return _StepCatalog({(step.module, step.function_name): step for step in list_steps()})


@dataclass(frozen=True)
class _NodeBuilder:
    catalog: _StepCatalog
    graph: WorkflowGraph

    def build_function(self, function: FunctionDefinition) -> WorkflowFunction:
        with _build_in_function():
            return WorkflowFunction(
                id=function.name,
                name=function.name,
                parameters=[_build_function_parameter(held) for held in function.parameters],
                steps=self.build_block(function.steps, _find_first_input(function)),
                result=_build_form_value(function.result, f"the result of {function.name!r}"),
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
            case CallStep():
                return self._build_call_node(item, read_by_default)
            case FinishCheck():
                return _build_finished_when_node(item)
            case _:
                assert_never(item)

    def _build_step_node(self, call: StepCall, read_by_default: object) -> WorkflowStepNode:
        bound = _build_bound_call(call)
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
                condition.condition, f"the condition {condition.step_id!r}"
            ),
            then=self.build_block(condition.then, condition.branch_input),
            otherwise=self.build_block(condition.otherwise, condition.branch_input),
        )

    def _build_loop_until_node(self, loop: LoopStep) -> WorkflowLoopUntilNode:
        return WorkflowLoopUntilNode(
            kind="loop_until",
            id=loop.step_id,
            max_passes=_build_form_value(loop.max_passes, f"the loop {loop.step_id!r}"),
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
            start=MISSING if is_start_by_default else _build_form_value(loop.start, place),
            items=_build_form_value(loop.items, place),
            body=self.build_block(loop.steps, LoopInput()),
        )

    def _build_call_node(self, call: CallStep, read_by_default: object) -> WorkflowCallNode:
        """The input is left out when the call reads the output above it, or when its function
        takes no network first."""
        function = self.graph.find_function(call.function_name)
        takes_input = function is not None and _find_first_input(function) is not None
        is_default = call.input == read_by_default and read_by_default is not None
        place = f"the call {call.step_id!r}"
        arguments = {name: _build_form_value(value, place) for name, value in call.arguments}
        return WorkflowCallNode(
            kind="call",
            id=call.step_id,
            function=call.function_name,
            input=MISSING
            if not takes_input or is_default or call.input is None
            else _build_form_value(call.input, place),
            arguments=arguments or MISSING,
        )


@contextmanager
def _build_in_function() -> Iterator[None]:
    token = _IS_IN_FUNCTION.set(True)
    try:
        yield
    finally:
        _IS_IN_FUNCTION.reset(token)


def _find_first_input(function: FunctionDefinition) -> Var | None:
    first = function.parameters[0] if function.parameters else None
    return Var(first.name) if first is not None and first.value_type is Network else None


def _build_function_parameter(parameter: Variable) -> WorkflowFunctionParameter:
    is_network = parameter.value_type is Network
    place = f"the default of the parameter {parameter.name!r}"
    return WorkflowFunctionParameter(
        name=parameter.name,
        type=NETWORK_PARAMETER_TYPE if is_network else parameter.value_type.__name__,
        default=_build_form_value(parameter.default, place) if parameter.has_default else MISSING,
    )


@dataclass(frozen=True)
class _BoundCall:
    """``input_name`` names the parameter through which the step reads the step before it,
    when the step has one."""

    call: StepCall
    input_name: str | None
    arguments: Mapping[str, object]

    def build_input(self, read_by_default: object) -> JsonValue | MISSING:
        if self.input_name is None or self.input_name not in self.arguments:
            return MISSING
        given = self.arguments[self.input_name]
        # Nothing is read by default before the first step, and a None input is a plain value.
        if read_by_default is not None and given == read_by_default:
            return MISSING
        return _build_form_value(given, self.call.build_argument_place(self.input_name))

    def build_keywords(self) -> dict[str, JsonValue] | MISSING:
        keywords = {
            name: _build_form_value(value, self.call.build_argument_place(name))
            for name, value in self.arguments.items()
            if name != self.input_name
        }
        return keywords or MISSING


def _build_bound_call(call: StepCall) -> _BoundCall:
    try:
        arguments = bind_arguments(call)
    except UnknownArgumentError as error:
        raise UnconvertibleGraphError(str(error)) from error
    return _BoundCall(call, find_input_name(call.function), arguments)


def _build_finished_when_node(check: FinishCheck) -> WorkflowFinishedWhenNode:
    return WorkflowFinishedWhenNode(
        kind="finished_when",
        condition=_build_form_value(check.condition, _FINISH_CHECK_PLACE),
        value=_build_form_value(check.value, _FINISH_CHECK_PLACE),
    )


def _build_variable(variable: Variable) -> WorkflowVariable:
    place = f"the default of the variable {variable.name!r}"
    return WorkflowVariable(
        name=variable.name,
        type=variable.value_type.__name__,
        framework=MISSING if variable.framework is None else variable.framework,
        default=_build_form_value(variable.default, place) if variable.has_default else MISSING,
    )


def build_step_description(step: StepDescription) -> WorkflowStepDescription:
    return WorkflowStepDescription(
        name=step.name,
        version=step.version,
        label=step.label,
        group=step.group,
        description=step.description,
        package=step.package,
        is_editable=step.is_editable,
        parameters=[_build_step_parameter(held) for held in step.parameters],
        output=_build_step_value_type(step.output),
    )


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
        is_optional=value_type.is_optional,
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


def _build_form_value(value: object, place: str) -> JsonValue:
    match value:
        case Var() | Output() | LoopInput() | LoopItem():
            return _build_reference(value)
        case PassNumber():
            return {"$pass_number": {}}
        case Previous():
            return {"$previous": _build_reference(value.reference)}
        case Subtraction() | Division() | Absolute():
            return _build_arithmetic(value, place)
        case Set() | Add() | Scale():
            return {_CHANGE_KEYS[type(value)]: _build_form_value(value.value, place)}
        case Comparison() | All() | AnyOf() | Not():
            return _build_condition(value, place)
        case _:
            return _build_plain_value(value, place)


def _build_reference(reference: Var | Output | LoopInput | LoopItem) -> JsonValue:
    match reference:
        case Var():
            return {"$param" if _IS_IN_FUNCTION.get() else "$var": reference.name}
        case Output():
            return {"$output": reference.step_id, "attributes": list(reference.attributes)}
        case LoopInput():
            return {"$loop_input": {}}
        case LoopItem():
            return {"$loop_item": {}}


def _build_arithmetic(arithmetic: Subtraction | Division | Absolute, place: str) -> JsonValue:
    match arithmetic:
        case Subtraction():
            return {"$subtract": _build_operands(arithmetic, place)}
        case Division():
            return {"$divide": _build_operands(arithmetic, place)}
        case Absolute():
            return {"$abs": _build_form_value(arithmetic.value, place)}


def _build_operands(arithmetic: Subtraction | Division, place: str) -> JsonValue:
    return [_build_form_value(side, place) for side in (arithmetic.left, arithmetic.right)]


def _build_condition(condition: Comparison | All | AnyOf | Not, place: str) -> JsonValue:
    match condition:
        case Comparison():
            return {"$compare": _build_comparison(condition, place)}
        case All():
            return {"$all": [_build_form_value(joined, place) for joined in condition.conditions]}
        case AnyOf():
            return {"$any": [_build_form_value(joined, place) for joined in condition.conditions]}
        case Not():
            return {"$not": _build_form_value(condition.condition, place)}


def _build_comparison(comparison: Comparison, place: str) -> JsonValue:
    return {
        "left": _build_form_value(comparison.left, place),
        "operator": comparison.operator,
        "right": _build_form_value(comparison.right, place),
    }


def _build_plain_value(value: object, place: str) -> JsonValue:
    match value:
        # Before str and int, which a StrEnum or an IntEnum member also is.
        case Enum():
            return _build_plain_value(value.value, place)
        case BaseModel():
            return _build_object(build_written_fields(value), place)
        case dict():
            return _build_object(value, place)
        case list() | tuple():
            return [_build_form_value(member, place) for member in value]
        case None | bool() | int() | float() | str():
            return value
        case _:
            raise UnconvertibleGraphError(
                f"{place} holds {value!r}, which the JSON form cannot hold"
            )


def _build_object(entries: Mapping[Any, object], place: str) -> JsonValue:
    return {
        _validate_key(key, place): _build_form_value(entry, place) for key, entry in entries.items()
    }


def _validate_key(key: object, place: str) -> str:
    # Not isinstance: a StrEnum member key would read back as a plain text.
    if type(key) is not str:
        raise UnconvertibleGraphError(
            f"{place} holds the dict key {key!r}, and a key of the JSON form is a str"
        )
    return key
