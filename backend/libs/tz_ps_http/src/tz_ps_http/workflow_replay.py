"""Replay a ``WorkflowForm`` as calls to the fluent API, which is the write direction of
the form ``workflow_forms`` writes.

#817 says the HTTP API translates each request into calls to the fluent API and accepts no
Python code to run, so nothing here builds a graph by hand: every node becomes a builder
call, and the builder's own checks refuse a document the fluent API would refuse.

The builder is strict (``tz_ps_workflow._values.validate_value_type``), and JSON has no
tuple, no enum member and no model, so each value is turned back by the annotation of the
parameter it goes to: decision 2 of #1438. One conversion is not refused but is still
wrong — pydantic's strict mode lets an ``int`` stand for a ``float`` — so a whole number
going to a ``float`` is turned into one, or a read and a save of an unchanged workflow
would store ``20`` where the fluent API stored ``20.0``.
"""

from __future__ import annotations

import functools
import inspect
import sys
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from enum import Enum
from types import UnionType
from typing import Annotated, Any, Final, Union, assert_never, get_args, get_origin

from pydantic import MISSING, BaseModel, JsonValue, TypeAdapter, ValidationError
from tz_ps_models import NetworkRef
from tz_ps_workflow import (
    All,
    Branch,
    FunctionBody,
    LoopBody,
    LoopInput,
    LoopItem,
    Not,
    Output,
    PassNumber,
    Previous,
    StepDescription,
    Var,
    Workflow,
    list_steps,
)
from tz_ps_workflow import Any as AnyOf
from tz_ps_workflow.graph import Absolute, Comparison, Division, Subtraction, get_annotations
from tz_ps_workflow.steps import Add, Scale, Set

from tz_ps_conductor import Network
from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.workflow_forms import (
    NETWORK_PARAMETER_TYPE,
    WorkflowCallNode,
    WorkflowConditionNode,
    WorkflowFinishedWhenNode,
    WorkflowForEachNode,
    WorkflowForm,
    WorkflowFunction,
    WorkflowLoopUntilNode,
    WorkflowNode,
    WorkflowStepNode,
    WorkflowVariable,
)

_CHANGES: Final[Mapping[str, type[Add | Scale | Set]]] = {
    "$set": Set,
    "$add": Add,
    "$scale": Scale,
}
KNOWN_MARKERS: Final[frozenset[str]] = frozenset(
    {
        "$var",
        "$param",
        "$output",
        "$loop_input",
        "$loop_item",
        "$pass_number",
        "$previous",
        "$abs",
        "$divide",
        "$subtract",
        "$compare",
        "$all",
        "$any",
        "$not",
        *_CHANGES,
    }
)
"""Every marker this module reads. A milestone that adds one to the form adds it here
too, and `test_the_replay_knows_every_marker_the_form_can_write` fails until it does."""

_BUILT_IN_VARIABLE_TYPES: Final[Mapping[str, type]] = {
    "NetworkRef": NetworkRef,
    "bool": bool,
    "float": float,
    "int": int,
    "str": str,
}
_UNION_ORIGINS: Final = frozenset({Union, UnionType})


def build_workflow(form: WorkflowForm) -> Workflow:
    """Raises ``InvalidWorkflowError``, whose ``location`` is the path in the form, for a
    document the builder or a conversion refuses."""
    catalog = _StepCatalog.build()
    # Guarded here rather than through _run_builder_call, which answers None: Workflow()
    # validates the name, and a bare call would let MalformedNameError and
    # ReservedNameError escape unmapped instead of as a located 422.
    try:
        workflow = Workflow(form.name)
    except ValueError as refusal:
        raise InvalidWorkflowError("name", str(refusal)) from refusal
    for index, variable in enumerate(form.variables):
        _add_variable(workflow, variable, catalog, f"variables.{index}")
    functions = [] if form.functions is MISSING else form.functions
    types = _FunctionTypes.build(functions, catalog)
    for index in _sort_functions(functions):
        _add_function(workflow, functions[index], catalog, f"functions.{index}", types)
    _add_block(workflow, form.steps, catalog, "steps", types)
    return workflow


@dataclass(frozen=True)
class _FunctionTypes:
    """The type of each parameter of each function of the form, by the function's name, so a
    call's argument is turned back by the type of the parameter it goes to."""

    parameters: Mapping[str, Mapping[str, Any]]

    @classmethod
    def build(cls, functions: Sequence[WorkflowFunction], catalog: _StepCatalog) -> _FunctionTypes:
        parameters: dict[str, dict[str, Any]] = {}
        for index, function in enumerate(functions):
            parameters[function.name] = {
                parameter.name: _get_parameter_type(
                    parameter.type, catalog, f"functions.{index}.parameters.{place}.type"
                )
                for place, parameter in enumerate(function.parameters)
            }
        return cls(parameters)

    def find(self, function: str, name: str) -> Any:
        return self.parameters.get(function, {}).get(name)


def _get_parameter_type(name: str, catalog: _StepCatalog, place: str) -> type:
    return Network if name == NETWORK_PARAMETER_TYPE else catalog.get_variable_type(name, place)


def _sort_functions(functions: Sequence[WorkflowFunction]) -> list[int]:
    """Each function after every function that it calls, the form's order otherwise, so the
    builder meets no call before its function. A cycle is refused as recursion."""
    by_name = {function.name: index for index, function in enumerate(functions)}
    ordered: list[int] = []
    visiting: set[int] = set()

    def visit(index: int) -> None:
        if index in ordered:
            return
        if index in visiting:
            raise InvalidWorkflowError(
                f"functions.{index}",
                f"the function {functions[index].name!r} calls itself, through another "
                "function or not, and a function may not call itself",
            )
        visiting.add(index)
        for called in _iterate_called_names(functions[index].steps):
            if called in by_name:
                visit(by_name[called])
        visiting.discard(index)
        ordered.append(index)

    for index in range(len(functions)):
        visit(index)
    return ordered


def _iterate_called_names(nodes: Sequence[WorkflowNode]) -> Iterable[str]:
    for node in nodes:
        if isinstance(node, WorkflowCallNode):
            yield node.function
        elif isinstance(node, WorkflowConditionNode):
            yield from _iterate_called_names([*node.then, *node.otherwise])
        elif isinstance(node, WorkflowLoopUntilNode | WorkflowForEachNode):
            yield from _iterate_called_names(node.body)


def _add_function(
    workflow: Workflow,
    function: WorkflowFunction,
    catalog: _StepCatalog,
    place: str,
    types: _FunctionTypes,
) -> None:
    body = FunctionBody()
    for index, parameter in enumerate(function.parameters):
        parameter_place = f"{place}.parameters.{index}"
        value_type = _get_parameter_type(parameter.type, catalog, f"{parameter_place}.type")
        keywords: dict[str, object] = {}
        if parameter.default is not MISSING:
            keywords["default"] = _build_value(
                parameter.default, value_type, f"{parameter_place}.default"
            )
        add = functools.partial(body.add_parameter, parameter.name, value_type, **keywords)
        _run_builder_call(add, parameter_place)
    _add_block(body, function.steps, catalog, f"{place}.steps", types)
    body.set_result(_build_value(function.result, None, f"{place}.result"))
    _run_builder_call(lambda: workflow.add_function(function.name, body), place)


def _add_variable(
    workflow: Workflow, variable: WorkflowVariable, catalog: _StepCatalog, place: str
) -> None:
    """A variable that names a framework holds a network, which has its own call."""
    value_type = catalog.get_variable_type(variable.type, f"{place}.type")
    keywords: dict[str, object] = {}
    if variable.default is not MISSING:
        keywords["default"] = _build_value(variable.default, value_type, f"{place}.default")
    if isinstance(variable.framework, str):
        framework = variable.framework
        _run_builder_call(
            lambda: workflow.add_network_variable(variable.name, framework=framework, **keywords),
            place,
        )
        return
    _run_builder_call(lambda: workflow.add_variable(variable.name, value_type, **keywords), place)


def _add_block(
    block: Workflow | Branch | LoopBody | FunctionBody,
    nodes: Sequence[WorkflowNode],
    catalog: _StepCatalog,
    place: str,
    functions: _FunctionTypes | None = None,
) -> None:
    for index, node in enumerate(nodes):
        _add_node(block, node, catalog, f"{place}.{index}", functions or _FunctionTypes({}))


def _add_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowNode,
    catalog: _StepCatalog,
    place: str,
    functions: _FunctionTypes,
) -> None:
    match node:
        case WorkflowStepNode():
            _add_step_node(block, node, catalog, place)
        case WorkflowConditionNode():
            _add_condition_node(block, node, catalog, place, functions)
        case WorkflowLoopUntilNode():
            _add_loop_node(block, node, catalog, place, functions)
        case WorkflowFinishedWhenNode():
            _add_finished_when_node(block, node, catalog, place)
        case WorkflowForEachNode():
            _add_for_each_node(block, node, catalog, place, functions)
        case WorkflowCallNode():
            _add_call_node(block, node, place, functions)
        case _:
            assert_never(node)


def _add_call_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowCallNode,
    place: str,
    functions: _FunctionTypes,
) -> None:
    call_input = None if node.input is MISSING else _build_value(node.input, None, f"{place}.input")
    given = {} if node.arguments is MISSING else node.arguments
    arguments = {
        name: _build_value(value, functions.find(node.function, name), f"{place}.arguments.{name}")
        for name, value in given.items()
    }
    _run_builder_call(
        lambda: block.add_call(node.id, node.function, call_input, **arguments), place
    )


def _add_step_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowStepNode,
    catalog: _StepCatalog,
    place: str,
) -> None:
    function = catalog.get_function(node.step, f"{place}.step")
    annotations = _AnnotatedParameters.build(function)
    arguments: list[Any] = []
    if node.input is not MISSING:
        arguments.append(_build_value(node.input, annotations.input_type, f"{place}.input"))
    given_keywords = {} if node.keywords is MISSING else node.keywords
    keywords = {
        name: _build_value(given, annotations.find(name), f"{place}.keywords.{name}")
        for name, given in given_keywords.items()
    }
    _run_builder_call(lambda: block.add_step(node.id, function, *arguments, **keywords), place)


def _add_condition_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowConditionNode,
    catalog: _StepCatalog,
    place: str,
    functions: _FunctionTypes,
) -> None:
    condition = _build_value(node.condition, None, f"{place}.condition")
    then, otherwise = Branch(), Branch()
    _add_block(then, node.then, catalog, f"{place}.then", functions)
    _add_block(otherwise, node.otherwise, catalog, f"{place}.otherwise", functions)
    _run_builder_call(
        lambda: block.add_condition(node.id, condition, then=then, otherwise=otherwise), place
    )


def _add_loop_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowLoopUntilNode,
    catalog: _StepCatalog,
    place: str,
    functions: _FunctionTypes,
) -> None:
    max_passes = _build_value(node.max_passes, int, f"{place}.max_passes")
    body = LoopBody()
    _add_block(body, node.body, catalog, f"{place}.body", functions)
    _run_builder_call(
        lambda: block.add_loop_until(
            node.id, body=body, max_passes=max_passes, on_limit=node.on_limit
        ),
        place,
    )


def _add_for_each_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowForEachNode,
    catalog: _StepCatalog,
    place: str,
    functions: _FunctionTypes,
) -> None:
    items = _build_value(node.items, Any, f"{place}.items")
    start = None if node.start is MISSING else _build_value(node.start, Any, f"{place}.start")
    body = LoopBody()
    _add_block(body, node.body, catalog, f"{place}.body", functions)
    _run_builder_call(
        lambda: block.add_for_each(node.id, items=items, body=body, start=start), place
    )


def _add_finished_when_node(
    block: Workflow | Branch | LoopBody | FunctionBody,
    node: WorkflowFinishedWhenNode,
    catalog: _StepCatalog,
    place: str,
) -> None:
    del catalog
    if not isinstance(block, LoopBody):
        raise InvalidWorkflowError(place, "a finished-when test is only a step of a loop's body")
    condition = _build_value(node.condition, None, f"{place}.condition")
    value = _build_value(node.value, None, f"{place}.value")
    _run_builder_call(lambda: block.set_finished_when(condition, value=value), place)


def _run_builder_call(work: Callable[[], object], place: str) -> None:
    """Every builder error becomes one 422 at the place that raised it: decision 7 of
    #1438. The builder checks the whole graph on each call, so the first refusal stops the
    replay."""
    try:
        work()
    except ValueError as refusal:
        raise _build_refusal(place, refusal) from refusal


def _build_refusal(place: str, refusal: ValueError) -> InvalidWorkflowError:
    """The builder puts the step and the parameter on a ``WorkflowError`` through
    ``set_refusal_place``, and a check shows the refusal on that node and that field."""
    return InvalidWorkflowError(
        place,
        str(refusal),
        getattr(refusal, "step_id", None),
        getattr(refusal, "parameter", None),
    )


@dataclass(frozen=True)
class _StepCatalog:
    """The steps this server installs, by the name the form carries, and the enums their
    signatures name, by the name a variable's type carries: decision 15 of #1438."""

    functions: Mapping[str, Callable[..., object]]
    variable_types: Mapping[str, type]

    @classmethod
    def build(cls) -> _StepCatalog:
        functions = {step.name: _get_function(step) for step in list_steps()}
        return cls(
            functions,
            {**_BUILT_IN_VARIABLE_TYPES, **_list_step_enums(functions.values())},
        )

    def get_function(self, name: str, place: str) -> Callable[..., object]:
        found = self.functions.get(name)
        if found is None:
            raise InvalidWorkflowError(place, f"this server installs no step named {name!r}")
        return found

    def get_variable_type(self, name: str, place: str) -> type:
        found = self.variable_types.get(name)
        if found is None:
            raise InvalidWorkflowError(
                place,
                f"a variable holds a NetworkRef, bool, int, float, str or an Enum a step "
                f"module of this server defines, and none of them is named {name!r}",
            )
        return found


def _get_function(step: StepDescription) -> Callable[..., object]:
    """``list_steps`` has imported every announced module, so the function is on it."""
    found: Callable[..., object] = getattr(sys.modules[step.module], step.function_name)
    return found


def _list_step_enums(functions: Iterable[Callable[..., object]]) -> dict[str, type]:
    """Every enum a registered step's signature names, so a variable of one reads back."""
    found: dict[str, type] = {}
    for function in functions:
        for annotation in _list_annotations(function):
            for held in _iterate_members(annotation):
                if isinstance(held, type) and issubclass(held, Enum):
                    found[held.__name__] = held
    return found


def _list_annotations(function: Callable[..., object]) -> list[Any]:
    try:
        return list(get_annotations(function).values())
    except Exception:  # noqa: BLE001 - a step whose annotations do not resolve has no enum here
        return []


def _iterate_members(annotation: Any) -> list[Any]:
    arguments = get_args(annotation)
    if not arguments:
        return [annotation]
    return [member for argument in arguments for member in _iterate_members(argument)]


@dataclass(frozen=True)
class _AnnotatedParameters:
    """What each argument of one step is annotated with. A name the signature does not
    hold is an entry of its ``**`` parameter."""

    by_name: Mapping[str, Any]
    entry_type: Any
    input_type: Any

    @classmethod
    def build(cls, function: Callable[..., object]) -> _AnnotatedParameters:
        """Through ``get_annotations``, not the signature: a step module writes
        ``from __future__ import annotations``, so its parameters hold strings."""
        hints = get_annotations(function)
        parameters = list(inspect.signature(function).parameters.values())
        entry = next(
            (
                hints.get(parameter.name)
                for parameter in parameters
                if parameter.kind is inspect.Parameter.VAR_KEYWORD
            ),
            None,
        )
        first = hints.get(parameters[0].name) if parameters else None
        return cls(hints, entry, first)

    def find(self, name: str) -> Any:
        return self.by_name.get(name, self.entry_type)


def _build_value(given: JsonValue, annotation: Any, place: str) -> Any:
    """A ``$`` marker is a reference, a change or a condition; anything else is a plain
    value, turned back by ``annotation``.

    Answers ``Any``: what a JSON value becomes is not known until it is read, and the
    builder is what checks it. Every call here is wrapped in ``_call``.
    """
    if isinstance(given, dict):
        marked = _find_marker(given, place)
        if marked is not None:
            return _build_marked_value(marked, given, place)
    return _build_plain_value(given, annotation, place)


def _find_marker(given: Mapping[str, JsonValue], place: str) -> str | None:
    marked = [key for key in given if key.startswith("$")]
    if not marked:
        return None
    if len(marked) > 1 or (len(given) > 1 and marked[0] != "$output"):
        raise InvalidWorkflowError(
            place, f"{sorted(given)} is neither one marked value nor a plain object"
        )
    return marked[0]


def _build_operands(given: JsonValue, place: str) -> tuple[Any, Any]:
    if not isinstance(given, list) or len(given) != 2:
        raise InvalidWorkflowError(place, "arithmetic takes a list of two values")
    return _build_value(given[0], None, place), _build_value(given[1], None, place)


def _build_marked_value(marker: str, given: Mapping[str, JsonValue], place: str) -> Any:
    match marker:
        case "$var" | "$param":
            return Var(_read_text(given[marker], place))
        case "$output":
            attributes = given.get("attributes") or []
            if not isinstance(attributes, list):
                raise InvalidWorkflowError(place, "the attributes of an output are a list")
            return Output(
                _read_text(given["$output"], place),
                tuple(_read_text(held, place) for held in attributes),
            )
        case "$loop_input":
            return LoopInput()
        case "$loop_item":
            return LoopItem()
        case "$pass_number":
            return PassNumber()
        case "$previous":
            return Previous(_build_value(given["$previous"], None, place))
        case "$abs":
            return Absolute(_build_value(given["$abs"], None, place))
        case "$divide" | "$subtract":
            left, right = _build_operands(given[marker], place)
            return Division(left, right) if marker == "$divide" else Subtraction(left, right)
        case "$set" | "$add" | "$scale":
            return _CHANGES[marker](_build_value(given[marker], None, place))
        case "$compare":
            return _build_comparison(given["$compare"], place)
        case "$all" | "$any":
            joined = _build_joined(given[marker], place)
            return All(*joined) if marker == "$all" else AnyOf(*joined)
        case "$not":
            return Not(_build_value(given["$not"], None, place))
        case _:
            raise InvalidWorkflowError(place, f"this server does not know the marker {marker!r}")


def _build_comparison(given: JsonValue, place: str) -> Comparison:
    if not isinstance(given, dict) or not {"left", "operator", "right"} <= set(given):
        raise InvalidWorkflowError(place, "a comparison holds 'left', 'operator' and 'right'")
    operator = _read_text(given["operator"], place)
    try:
        return Comparison(
            _build_value(given["left"], None, place),
            operator,  # type: ignore[arg-type]
            _build_value(given["right"], None, place),
        )
    except ValueError as refusal:
        raise InvalidWorkflowError(place, str(refusal)) from refusal


def _build_joined(given: JsonValue, place: str) -> list[Any]:
    if not isinstance(given, list):
        raise InvalidWorkflowError(place, "a joined condition holds a list of conditions")
    return [_build_value(held, None, place) for held in given]


def _read_text(given: JsonValue, place: str) -> str:
    if not isinstance(given, str):
        raise InvalidWorkflowError(place, f"{given!r} is not a name")
    return given


def _build_plain_value(given: JsonValue, annotation: Any, place: str) -> Any:
    """Nothing is guessed from the JSON type: the annotation decides, and an annotation
    that would allow two conversions is refused rather than picked between."""
    if annotation is None or annotation is inspect.Parameter.empty:
        return given
    members = [member for member in _list_union_members(annotation) if member is not type(None)]
    built = [_build_conversion(given, member) for member in members]
    answered = [held.value for held in built if held.is_converted]
    if len(answered) > 1:
        raise InvalidWorkflowError(
            place,
            f"{given!r} could be read as more than one of {_build_type_names(members)}, so this "
            "server will not choose; the fluent API takes such a value directly",
        )
    return answered[0] if answered else given


def _list_union_members(annotation: Any) -> list[Any]:
    if get_origin(annotation) in _UNION_ORIGINS:
        return [
            member for argument in get_args(annotation) for member in _list_union_members(argument)
        ]
    return [annotation]


def _build_type_names(members: Sequence[Any]) -> str:
    return ", ".join(getattr(member, "__name__", str(member)) for member in members)


@dataclass(frozen=True)
class _Converted:
    is_converted: bool
    value: object = None


def _build_conversion(given: JsonValue, annotation: Any) -> _Converted:
    """Whether ``annotation`` reads ``given`` as something other than the JSON value, and
    what it reads. A value the annotation already holds converts to itself and is not
    counted as a second reading."""
    # First: get_annotations keeps the Annotated wrapper, so every branch below would
    # otherwise skip a parameter that carries one, and the JSON value would reach the
    # builder unconverted. The builder still enforces the Annotated constraint itself.
    annotation = _remove_metadata(annotation)
    if isinstance(annotation, type) and issubclass(annotation, Enum):
        return _build_member(given, annotation)
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return _validate(given, annotation)
    if get_origin(annotation) is tuple and isinstance(given, list):
        return _validate(given, annotation)
    if _is_list_of_models(annotation) and isinstance(given, list):
        return _validate(given, annotation)
    if annotation is float and isinstance(given, int) and not isinstance(given, bool):
        return _build_float(given)
    return _Converted(False)


def _remove_metadata(annotation: Any) -> Any:
    return get_args(annotation)[0] if get_origin(annotation) is Annotated else annotation


def _is_list_of_models(annotation: Any) -> bool:
    """A list whose member is a model, whose JSON members are objects the builder refuses
    while they are still dictionaries. Every other list keeps its JSON form."""
    if get_origin(annotation) is not list:
        return False
    members = get_args(annotation)
    return len(members) == 1 and isinstance(members[0], type) and issubclass(members[0], BaseModel)


def _build_float(given: int) -> _Converted:
    try:
        return _Converted(True, float(given))
    except OverflowError:
        # Outside the float range. Not converted, so the builder refuses it at its place.
        return _Converted(False)


def _build_member(given: JsonValue, annotation: type[Enum]) -> _Converted:
    try:
        return _Converted(True, annotation(given))
    except ValueError:
        return _Converted(False)


def _validate(given: JsonValue, annotation: Any) -> _Converted:
    try:
        return _Converted(True, TypeAdapter(annotation).validate_python(given))
    except ValidationError:
        return _Converted(False)
