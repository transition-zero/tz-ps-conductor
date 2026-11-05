from __future__ import annotations

import inspect
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from enum import Enum
from typing import Annotated, Any, Final, Literal, assert_never

from pydantic import MISSING, BaseModel, Field, JsonValue
from tz_ps_workflow import (
    All,
    LoopInput,
    Not,
    OnLimit,
    Output,
    StepDescription,
    UnknownArgumentError,
    Var,
    list_steps,
)
from tz_ps_workflow import Any as AnyOf
from tz_ps_workflow.graph import (
    Comparison,
    ConditionStep,
    FinishCheck,
    LoopStep,
    Step,
    StepCall,
    Variable,
    WorkflowGraph,
    bind_arguments,
    build_written_fields,
)
from tz_ps_workflow.steps import Add, Scale, Set

from tz_ps_http.errors import UnconvertibleGraphError

_INPUT_KINDS: Final = (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
_CHANGE_KEYS: Final[Mapping[type, str]] = {Set: "$set", Add: "$add", Scale: "$scale"}
_FINISH_CHECK_PLACE: Final = "a finished-when test"
_RESERVED_KEY_PREFIX: Final = "$"


class WorkflowVariable(BaseModel):
    name: str
    type: str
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


class WorkflowFinishedWhenNode(BaseModel):
    kind: Literal["finished_when"]
    condition: JsonValue
    value: JsonValue


WorkflowNode = Annotated[
    WorkflowStepNode | WorkflowConditionNode | WorkflowLoopUntilNode | WorkflowFinishedWhenNode,
    Field(discriminator="kind"),
]


class WorkflowForm(BaseModel):
    name: str
    variables: list[WorkflowVariable]
    steps: list[WorkflowNode]


class WorkflowStepDescription(BaseModel):
    version: int
    label: str | None
    group: str | None
    description: str | None


def build_workflow_form(graph: WorkflowGraph) -> WorkflowForm:
    """Raises ``UnconvertibleGraphError`` for a part of the graph that the form cannot hold."""
    nodes = _NodeBuilder(_build_step_catalog())
    return WorkflowForm(
        name=graph.name,
        variables=[_build_variable(variable) for variable in graph.variables],
        steps=nodes.build_block(graph.steps, None),
    )


def build_step_descriptions(graph: WorkflowGraph) -> dict[str, WorkflowStepDescription]:
    """The description of each step that the graph calls, by step name, as this server
    installs it."""
    catalog = _build_step_catalog()
    steps = (catalog.get_step(call) for call in _iterate_step_calls(graph.steps))
    return {step.name: _build_step_description(step) for step in steps}


def _build_form_value(value: object, place: str) -> JsonValue:
    match value:
        case Var() | Output() | LoopInput():
            return _build_reference(value)
        case Set() | Add() | Scale():
            return {_CHANGE_KEYS[type(value)]: _build_form_value(value.value, place)}
        case Comparison() | All() | AnyOf() | Not():
            return _build_condition(value, place)
        case _:
            return _build_plain_value(value, place)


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
        return _build_form_value(given, self._build_place(self.input_name))

    def build_keywords(self) -> dict[str, JsonValue] | MISSING:
        keywords = {
            name: _build_form_value(value, self._build_place(name))
            for name, value in self.arguments.items()
            if name != self.input_name
        }
        return keywords or MISSING

    def _build_place(self, name: str) -> str:
        return f"step {self.call.step_id!r}, argument {name!r},"


def _build_bound_call(call: StepCall) -> _BoundCall:
    try:
        arguments = bind_arguments(call)
    except UnknownArgumentError as error:
        raise UnconvertibleGraphError(str(error)) from error
    return _BoundCall(call, _find_input_name(call), arguments)


def _find_input_name(call: StepCall) -> str | None:
    """The rule of the builder in ``tz_ps_workflow._arguments``: a step that names no input
    reads the step before it through its first parameter, when that parameter takes a
    position."""
    first = next(iter(inspect.signature(call.function).parameters.values()), None)
    return first.name if first is not None and first.kind in _INPUT_KINDS else None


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
        default=_build_form_value(variable.default, place) if variable.has_default else MISSING,
    )


def _build_step_description(step: StepDescription) -> WorkflowStepDescription:
    return WorkflowStepDescription(
        version=step.version, label=step.label, group=step.group, description=step.description
    )


def _iterate_step_calls(steps: Iterable[Step]) -> Iterator[StepCall]:
    for step in steps:
        match step:
            case StepCall():
                yield step
            case ConditionStep():
                yield from _iterate_step_calls((*step.then, *step.otherwise))
            case LoopStep():
                yield from _iterate_step_calls(step.steps)


def _build_reference(reference: Var | Output | LoopInput) -> JsonValue:
    match reference:
        case Var():
            return {"$var": reference.name}
        case Output():
            return {"$output": reference.step_id, "attributes": list(reference.attributes)}
        case LoopInput():
            return {"$loop_input": {}}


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
    if key.startswith(_RESERVED_KEY_PREFIX):
        raise UnconvertibleGraphError(
            f"{place} holds the dict key {key!r}, and in the JSON form only a reference, a "
            f"change or a condition has a key that starts with {_RESERVED_KEY_PREFIX}"
        )
    return key
