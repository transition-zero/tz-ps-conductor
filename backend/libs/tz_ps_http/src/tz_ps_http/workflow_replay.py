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

import inspect
import sys
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from enum import Enum
from types import UnionType
from typing import Annotated, Any, Final, Union, assert_never, cast, get_args, get_origin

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
from tz_ps_workflow.edits import Reference
from tz_ps_workflow.errors import (
    TypeMismatchError,
    UnresolvedAnnotationError,
    WorkflowError,
    WorkflowNameClashError,
)
from tz_ps_workflow.graph import (
    Absolute,
    CallStep,
    Comparison,
    ComparisonOperator,
    ConditionStep,
    Division,
    ForEachStep,
    FunctionDefinition,
    LoopStep,
    Step,
    StepCall,
    Subtraction,
    Variable,
    WorkflowGraph,
    find_input_name,
    get_annotations,
    is_by_position,
    list_functions_in_call_order,
    remove_metadata,
    validate_value_type,
)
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
    WorkflowFunctionParameter,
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
_OPERANDS: Final[Mapping[str, type[Subtraction | Division]]] = {
    "$subtract": Subtraction,
    "$divide": Division,
}
NESTED_TOO_DEEP: Final = "this document is nested too deeply"
_COMPARISON_OPERATORS: Final[frozenset[str]] = frozenset(get_args(ComparisonOperator))

_BUILT_IN_VARIABLE_TYPES: Final[Mapping[str, type]] = {
    "NetworkRef": NetworkRef,
    "bool": bool,
    "float": float,
    "int": int,
    "str": str,
}
_NODE_PARAMETERS: Final = frozenset({"max_passes", "items", "start"})
_BLOCK_FIELDS: Final = frozenset({"then", "otherwise", "body"})
_UNION_ORIGINS: Final = frozenset({Union, UnionType})
_CONTAINER_ORIGINS: Final = frozenset({list, set, frozenset, dict})

_Block = Workflow | Branch | LoopBody | FunctionBody


def build_workflow(form: WorkflowForm) -> Workflow:
    """Raises ``InvalidWorkflowError``, whose ``location`` is the path in the form, for a
    document the builder or a conversion refuses."""
    catalog = _StepCatalog.build()
    workflow = _build_named_workflow(form.name)
    try:
        for index, variable in enumerate(form.variables):
            _add_variable(workflow, variable, catalog, f"variables.{index}")
        functions = [] if form.functions is MISSING else form.functions
        for index in _list_functions_in_call_order(functions):
            _replay_function(workflow, functions[index], catalog, f"functions.{index}")
        _replay_block(workflow, form.steps, catalog, "steps")
    except WorkflowNameClashError as refusal:
        raise InvalidWorkflowError("name", str(refusal)) from refusal
    return workflow


def _list_functions_in_call_order(functions: Sequence[WorkflowFunction]) -> list[int]:
    """The index of each function after every function that it calls, in the form's order
    otherwise, because the builder takes a call only to a function it already holds."""
    by_name = {function.name: index for index, function in enumerate(functions)}
    ordered: list[int] = []
    visiting: set[int] = set()

    def add_with_callees(index: int) -> None:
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
                add_with_callees(by_name[called])
        visiting.discard(index)
        ordered.append(index)

    for index in range(len(functions)):
        add_with_callees(index)
    return ordered


def _iterate_called_names(nodes: Sequence[WorkflowNode]) -> Iterator[str]:
    for node in nodes:
        match node:
            case WorkflowCallNode():
                yield node.function
            case WorkflowConditionNode():
                yield from _iterate_called_names([*node.then, *node.otherwise])
            case WorkflowLoopUntilNode() | WorkflowForEachNode():
                yield from _iterate_called_names(node.body)


def _replay_function(
    workflow: Workflow, function: WorkflowFunction, catalog: _StepCatalog, place: str
) -> None:
    """A function's name that clashes with the workflow's is placed on the function, which
    joins the workflow after the workflow is named."""
    body = _build_function_body(function, catalog, place)
    try:
        _run_builder_call(lambda: workflow.add_function(function.name, body), place)
    except WorkflowNameClashError as refusal:
        raise InvalidWorkflowError(f"{place}.name", str(refusal)) from refusal


def _build_function_body(
    function: WorkflowFunction, catalog: _StepCatalog, place: str
) -> FunctionBody:
    body = FunctionBody()
    parameters = _add_parameters(body, function.parameters, catalog, f"{place}.parameters")
    with catalog.set_function_scope(parameters):
        _replay_block(body, function.steps, catalog, f"{place}.steps")
        result = _build_value(function.result, None, f"{place}.result", catalog)
        result_type = catalog.find_declared_type(result)
    _run_builder_call(lambda: body.set_result(result), f"{place}.result")
    catalog.record_function(function.name, parameters, result_type)
    return body


def _add_parameters(
    body: FunctionBody,
    parameters: Sequence[WorkflowFunctionParameter],
    catalog: _StepCatalog,
    place: str,
) -> dict[str, Any]:
    """Answers the type of each parameter, by its name."""
    types: dict[str, Any] = {}
    for index, parameter in enumerate(parameters):
        parameter_place = f"{place}.{index}"
        value_type = _get_parameter_type(parameter.type, catalog, f"{parameter_place}.type")
        types[parameter.name] = value_type
        _add_parameter(body, parameter, value_type, parameter_place, catalog)
    return types


def _get_parameter_type(name: str, catalog: _StepCatalog, place: str) -> type:
    """A function takes a loaded network, never a reference to one."""
    if name == NETWORK_PARAMETER_TYPE:
        return Network
    found = catalog.variable_types.get(name)
    if found is None or found is NetworkRef:
        raise InvalidWorkflowError(
            place,
            f"a parameter holds a {NETWORK_PARAMETER_TYPE}, bool, int, float, str or an Enum a "
            f"step module of this server defines, and none of them is named {name!r}",
        )
    return catalog.get_variable_type(name, place)


def _add_parameter(
    body: FunctionBody,
    parameter: WorkflowFunctionParameter,
    value_type: type,
    place: str,
    catalog: _StepCatalog,
) -> None:
    if parameter.default is MISSING:
        _run_builder_call(lambda: body.add_parameter(parameter.name, value_type), place)
        return
    default = _build_value(parameter.default, value_type, f"{place}.default", catalog)
    _run_builder_call(
        lambda: body.add_parameter(parameter.name, value_type, default=default), place
    )


class _Ambiguous:
    """The type an Enum name binds to when more than one step module defines one."""


_AMBIGUOUS: Final[type] = _Ambiguous


def _build_named_workflow(name: str) -> Workflow:
    """``Workflow`` validates the name, and that refusal belongs to the form's own field
    rather than escaping as this package's malformed-name error."""
    try:
        return Workflow(name)
    except ValueError as refusal:
        raise InvalidWorkflowError("name", str(refusal)) from refusal


def _add_variable(
    workflow: Workflow, variable: WorkflowVariable, catalog: _StepCatalog, place: str
) -> None:
    value_type = catalog.get_variable_type(variable.type, f"{place}.type")
    catalog.record_variable(variable.name, value_type)
    framework = variable.framework
    if not isinstance(framework, str):
        _add_plain_variable(workflow, variable, value_type, place, catalog)
        return
    if value_type is not NetworkRef:
        raise InvalidWorkflowError(
            f"{place}.framework",
            f"a framework belongs to a variable that names a network, and {variable.type!r} "
            "does not",
        )
    _add_network_variable(workflow, variable, value_type, framework, place, catalog)


def _add_plain_variable(
    workflow: Workflow,
    variable: WorkflowVariable,
    value_type: type,
    place: str,
    catalog: _StepCatalog,
) -> None:
    if variable.default is MISSING:
        _run_builder_call(lambda: workflow.add_variable(variable.name, value_type), place)
        return
    default = _build_value(variable.default, value_type, f"{place}.default", catalog)
    _run_builder_call(
        lambda: workflow.add_variable(variable.name, value_type, default=default), place
    )


def _add_network_variable(
    workflow: Workflow,
    variable: WorkflowVariable,
    value_type: type,
    framework: str,
    place: str,
    catalog: _StepCatalog,
) -> None:
    """The builder refuses a network variable through ``add_variable``, and only
    ``add_network_variable`` records the framework that refuses a network of another one."""
    if variable.default is MISSING:
        _run_builder_call(
            lambda: workflow.add_network_variable(variable.name, framework=framework), place
        )
        return
    default = _build_value(variable.default, value_type, f"{place}.default", catalog)
    _run_builder_call(
        lambda: workflow.add_network_variable(variable.name, framework=framework, default=default),
        place,
    )


def _replay_block(
    block: _Block,
    nodes: Sequence[WorkflowNode],
    catalog: _StepCatalog,
    place: str,
    given: Any = None,
) -> None:
    """``given`` is the type of what the block gives its first node, where the catalog knows
    it; each later node is given the type of the node before it."""
    for index, node in enumerate(nodes):
        _replay_node(block, node, catalog, f"{place}.{index}", given)
        if hasattr(node, "id"):
            given = catalog.outputs.get(node.id)


def _replay_node(
    block: _Block,
    node: WorkflowNode,
    catalog: _StepCatalog,
    place: str,
    given: Any,
) -> None:
    try:
        match node:
            case WorkflowStepNode():
                _replay_step(block, node, catalog, place)
            case WorkflowConditionNode():
                _replay_condition(block, node, catalog, place, given)
            case WorkflowLoopUntilNode():
                _replay_loop(block, node, catalog, place, given)
            case WorkflowFinishedWhenNode():
                _replay_finished_when(block, node, catalog, place)
            case WorkflowForEachNode():
                _replay_for_each(block, node, catalog, place, given)
            case WorkflowCallNode():
                _replay_call(block, node, catalog, place)
            case _:
                assert_never(node)
    except InvalidWorkflowError as refusal:
        _set_refusal_place(refusal, node, place, catalog)
        raise


def _set_refusal_place(
    refusal: InvalidWorkflowError, node: WorkflowNode, place: str, catalog: _StepCatalog
) -> None:
    """A refusal the replay raised itself names no step, and belongs to the innermost node
    whose place holds its location; a finished-when test belongs to its loop."""
    if refusal.step_id is not None or isinstance(node, WorkflowFinishedWhenNode):
        return
    if refusal.location != place and not refusal.location.startswith(f"{place}."):
        return
    path = refusal.location.removeprefix(place).removeprefix(".")
    if _is_in_a_child_node(node, path):
        return
    refusal.step_id = node.id
    refusal.parameter = _find_parameter(node, path, catalog)


def _is_in_a_child_node(node: WorkflowNode, path: str) -> bool:
    field, _, rest = path.partition(".")
    if field not in _BLOCK_FIELDS:
        return False
    index = rest.partition(".")[0]
    children = getattr(node, field, ())
    return not (
        index.isdigit()
        and int(index) < len(children)
        and isinstance(children[int(index)], WorkflowFinishedWhenNode)
    )


def _find_parameter(node: WorkflowNode, path: str, catalog: _StepCatalog) -> str | None:
    field, _, rest = path.partition(".")
    if isinstance(node, WorkflowCallNode):
        return _find_call_parameter(node, field, rest, catalog)
    if not isinstance(node, WorkflowStepNode):
        return field if field in _NODE_PARAMETERS else None
    if field == "input":
        function = catalog.functions.get(node.step)
        return None if function is None else find_input_name(function)
    return None


def _find_call_parameter(
    node: WorkflowCallNode, field: str, rest: str, catalog: _StepCatalog
) -> str | None:
    """An argument goes by its parameter's name, and the input to the function's first
    parameter where that takes a network, the one parameter an input can go to."""
    if field == "arguments" and rest:
        return rest.partition(".")[0]
    if field == "input":
        first = next(iter(catalog.function_parameters.get(node.function, {}).items()), None)
        return first[0] if first is not None and first[1] is Network else None
    return None


def _replay_call(block: _Block, node: WorkflowCallNode, catalog: _StepCatalog, place: str) -> None:
    parameters = catalog.function_parameters.get(node.function, {})
    first_type = next(iter(parameters.values()), None)
    takes_input = node.function not in catalog.function_parameters or first_type is Network
    if node.input is not MISSING and not takes_input:
        raise InvalidWorkflowError(
            f"{place}.input",
            f"the function {node.function!r} takes no network first, so a call of it takes "
            "no input",
        )
    if node.input is None:
        raise InvalidWorkflowError(
            f"{place}.input", "the input of a call is a reference to a network, not null"
        )
    given = {} if node.arguments is MISSING else node.arguments
    first_name = next(iter(parameters), None)
    if node.input is not MISSING and first_type is Network and first_name in given:
        raise InvalidWorkflowError(
            f"{place}.input",
            f"the call gives the network {first_name!r} both as its input and in its "
            "arguments; it takes one of the two",
        )
    call_input = (
        None
        if node.input is MISSING
        else _build_value(node.input, first_type, f"{place}.input", catalog)
    )
    arguments = {
        name: _build_value(value, parameters.get(name), f"{place}.arguments.{name}", catalog)
        for name, value in given.items()
    }
    _run_builder_call(
        lambda: block.add_call(node.id, node.function, call_input, **arguments), place
    )
    catalog.record_output(node.id, catalog.function_results.get(node.function))


def _replay_step(
    block: _Block,
    node: WorkflowStepNode,
    catalog: _StepCatalog,
    place: str,
) -> None:
    function = catalog.get_function(node.step, f"{place}.step")
    annotations = _build_annotated_parameters(function, f"{place}.step")
    arguments: list[Any] = []
    if node.input is not MISSING:
        arguments.append(
            _build_value(node.input, annotations.input_type, f"{place}.input", catalog)
        )
    given_keywords = {} if node.keywords is MISSING else node.keywords
    keywords = {
        name: _build_named_keyword(
            node.id, given, annotations, name, f"{place}.keywords.{name}", catalog
        )
        for name, given in given_keywords.items()
    }
    unnamed = _build_the_unnamed_input(block, node, annotations, keywords, place)
    arguments += unnamed
    arguments += annotations.read_positional_arguments(keywords)
    _run_builder_call(lambda: block.add_step(node.id, function, *arguments, **keywords), place)
    if unnamed:
        block._add_ids_by_position((node.id,))
    catalog.record_output(node.id, annotations.answer_type)


def _build_the_unnamed_input(
    block: _Block,
    node: WorkflowStepNode,
    annotations: _AnnotatedParameters,
    keywords: Mapping[str, Any],
    place: str,
) -> list[Any]:
    """The input of a step that names none, where the replay has to pass it itself.

    Python cannot pass a later argument by position and leave the first parameter unbound,
    so ``add_step`` adds nothing for a step whose later arguments must go by position, and
    the block's own answer goes first instead. A variadic step is one of these, and the
    form writes no input for it. Empty for every other step, which ``add_step`` binds.
    """
    if node.input is not MISSING:
        return []
    held = [
        parameter.name for parameter in annotations.after_the_input if parameter.name in keywords
    ]
    if not held:
        return []
    previous = block.find_input_for_the_next_step()
    if previous is None:
        raise InvalidWorkflowError(
            f"{place}.input",
            f"the step takes {held} by position, so it cannot read the step before it, and "
            "this is the first step of its block",
        )
    return [previous]


def _build_named_keyword(
    step_id: str,
    given: JsonValue,
    annotations: _AnnotatedParameters,
    name: str,
    place: str,
    catalog: _StepCatalog,
) -> Any:
    """A keyword may hold a dot, so its place in the form does not say where it ends."""
    try:
        return _build_keyword(given, annotations, name, place, catalog)
    except InvalidWorkflowError as refusal:
        refusal.step_id, refusal.parameter = step_id, name
        raise


def _build_keyword(
    given: JsonValue,
    annotations: _AnnotatedParameters,
    name: str,
    place: str,
    catalog: _StepCatalog,
) -> Any:
    """The argument of a ``*`` parameter is a list, and its annotation is of one member, so
    each member is read against it."""
    annotation = annotations.find(name)
    if not annotations.holds_many(name):
        return _build_value(given, annotation, place, catalog)
    if not isinstance(given, list):
        raise InvalidWorkflowError(place, f"the argument of {name!r} is a list of values")
    return [
        _build_value(held, annotation, f"{place}.{index}", catalog)
        for index, held in enumerate(given)
    ]


def _build_annotated_parameters(
    function: Callable[..., object], place: str
) -> _AnnotatedParameters:
    """A step module may use postponed annotations and name a symbol that is undefined at
    runtime. The decorator takes such a step and ``list_steps`` keeps it, so the refusal
    belongs to the step's place in the form rather than escaping as a 500."""
    try:
        return _AnnotatedParameters.build(function)
    except UnresolvedAnnotationError as refusal:
        raise InvalidWorkflowError(place, str(refusal)) from refusal


def _replay_condition(
    block: _Block,
    node: WorkflowConditionNode,
    catalog: _StepCatalog,
    place: str,
    given: Any,
) -> None:
    condition = _build_value(node.condition, None, f"{place}.condition", catalog)
    then, otherwise = Branch(), Branch()
    _replay_block(then, node.then, catalog, f"{place}.then", given)
    _replay_block(otherwise, node.otherwise, catalog, f"{place}.otherwise", given)
    _run_builder_call(
        lambda: block.add_condition(node.id, condition, then=then, otherwise=otherwise), place
    )
    catalog.record_output(node.id, _find_branches_output_type(node, catalog, given))


def _find_branches_output_type(
    node: WorkflowConditionNode, catalog: _StepCatalog, given: Any
) -> Any:
    """None where a branch ends on a node that answers no type. An empty branch ends on
    ``given``, as the validator reads it."""
    then, otherwise = (
        catalog.outputs.get(getattr(branch[-1], "id", "")) if branch else given
        for branch in (node.then, node.otherwise)
    )
    return _find_common_type(then, otherwise)


def _find_common_type(then: Any, otherwise: Any) -> Any:
    """The type that both branches end on, or None where the two differ."""
    if then == otherwise:
        return then
    if remove_metadata(then) == remove_metadata(otherwise):
        return _build_keeping_type(then)
    return None


def _replay_loop(
    block: _Block,
    node: WorkflowLoopUntilNode,
    catalog: _StepCatalog,
    place: str,
    given: Any,
) -> None:
    max_passes = _build_value(node.max_passes, int, f"{place}.max_passes", catalog)
    body = LoopBody()
    with catalog.set_loop_scope(node.id, _LoopTypes(given)):
        _replay_block(body, node.body, catalog, f"{place}.body", given)
    add_loop = block._add_unfinished_loop if catalog.is_of_an_edit else block.add_loop_until
    _run_builder_call(
        lambda: add_loop(node.id, body=body, max_passes=max_passes, on_limit=node.on_limit),
        place,
    )
    catalog.record_output(node.id, given)


def _replay_for_each(
    block: _Block,
    node: WorkflowForEachNode,
    catalog: _StepCatalog,
    place: str,
    given: Any,
) -> None:
    items = _build_value(node.items, Any, f"{place}.items", catalog)
    start = (
        None if node.start is MISSING else _build_value(node.start, Any, f"{place}.start", catalog)
    )
    carried = given if start is None else catalog.find_declared_type(start)
    body = LoopBody()
    with catalog.set_loop_scope(node.id, _LoopTypes(carried, catalog.find_item_type(items))):
        _replay_block(body, node.body, catalog, f"{place}.body", carried)
    _run_builder_call(
        lambda: block.add_for_each(node.id, items=items, body=body, start=start), place
    )
    catalog.record_output(node.id, carried)


def _replay_finished_when(
    block: _Block,
    node: WorkflowFinishedWhenNode,
    catalog: _StepCatalog,
    place: str,
) -> None:
    if not isinstance(block, LoopBody):
        raise InvalidWorkflowError(place, "a finished-when test is only a step of a loop's body")
    condition = _build_value(node.condition, None, f"{place}.condition", catalog)
    value = _build_stop_value(node.value, f"{place}.value", catalog)
    _run_builder_call(lambda: block.set_finished_when(condition, value=value), place)


def _build_stop_value(given: JsonValue, place: str, catalog: _StepCatalog) -> Any:
    """A loop stops with a value of the type that its passes receive."""
    return _build_value(given, catalog.find_declared_type(LoopInput()), place, catalog)


def _run_builder_call(work: Callable[[], object], place: str) -> None:
    """Every builder error becomes one 422 at the place that raised it: decision 7 of
    #1438. The builder checks the whole graph on each call, so the first refusal stops the
    replay.

    A condition nested deeper than Python's own limit raises ``RecursionError`` from the
    builder's copy of it, which the parser reports the same way
    (``_parsed_graph.NESTED_TOO_DEEP``).
    """
    try:
        work()
    except WorkflowNameClashError:
        raise
    except ValueError as refusal:
        if isinstance(refusal, WorkflowError):
            raise InvalidWorkflowError(
                place, str(refusal), refusal.step_id, refusal.parameter
            ) from refusal
        raise InvalidWorkflowError(place, str(refusal)) from refusal
    except RecursionError as refusal:
        raise InvalidWorkflowError(place, NESTED_TOO_DEEP) from refusal


@dataclass(frozen=True)
class _LoopTypes:
    """What a pass of one loop receives, and the item it takes of a list; None where there is
    none, or this module cannot work its type out."""

    input_type: Any = None
    item_type: Any = None


_NO_LOOP: Final = _LoopTypes()


@dataclass(frozen=True)
class _StepCatalog:
    """The steps this server installs, by the name the form carries, and the enums their
    modules define, by the name a variable's type carries: decision 15 of #1438.

    ``declared`` fills as the form's variables are added, so a comparison with one of them
    reads its operand against the type that variable holds.
    """

    functions: Mapping[str, Callable[..., object]]
    variable_types: Mapping[str, type]
    declared: dict[str, type]
    outputs: dict[str, Any]
    function_parameters: dict[str, dict[str, Any]] = field(default_factory=dict)
    function_results: dict[str, Any] = field(default_factory=dict)
    loops: dict[str, _LoopTypes] = field(default_factory=dict)
    """By the id of each loop read so far."""

    is_of_an_edit: bool = False
    """Whether later operations can still change the tests of a loop that this replays."""

    _function_depth: list[None] = field(default_factory=list)
    _loops_around: list[_LoopTypes] = field(default_factory=list)

    @property
    def loop(self) -> _LoopTypes:
        """The innermost loop around what is read now, the one ``$loop_input`` and
        ``$loop_item`` read."""
        return self._loops_around[-1] if self._loops_around else _NO_LOOP

    @contextmanager
    def set_loop_scope(self, loop_id: str, types: _LoopTypes) -> Iterator[None]:
        """For the ``with`` block alone. A loop's own start and items are read outside it."""
        self.loops[loop_id] = types
        self.start_loop(loop_id)
        try:
            yield
        finally:
            self._loops_around.pop()

    def start_loop(self, loop_id: str) -> None:
        """As ``set_loop_scope``, for the rest of the catalog's life."""
        self._loops_around.append(self.loops.get(loop_id, _NO_LOOP))

    @property
    def is_in_function(self) -> bool:
        return bool(self._function_depth)

    @contextmanager
    def set_function_scope(self, parameters: Mapping[str, Any]) -> Iterator[None]:
        """For the ``with`` block alone, a ``Var`` reads a parameter and no variable."""
        held = dict(self.declared)
        self.start_function(parameters)
        try:
            yield
        finally:
            self._function_depth.pop()
            self.declared.clear()
            self.declared.update(held)

    def start_function(self, parameters: Mapping[str, Any]) -> None:
        """As ``set_function_scope``, for the rest of the catalog's life."""
        self.declared.clear()
        self.declared.update(parameters)
        self._function_depth.append(None)

    def record_function(self, name: str, parameters: Mapping[str, Any], result: Any) -> None:
        """The type of each parameter, in order, so a call's argument is turned back by the
        type of the parameter it goes to, and the result's type where ``find_declared_type``
        works it out, so a comparison with the call reads its other side against it."""
        self.function_parameters[name] = dict(parameters)
        if result is not None:
            self.function_results[name] = result

    @classmethod
    def build(cls, *, is_of_an_edit: bool = False) -> _StepCatalog:
        steps = list_steps()
        functions = {step.name: _get_function(step) for step in steps}
        enums = _list_step_enums(step.module for step in steps)
        return cls(
            functions,
            # The built-in names last: an Enum of a step module named ``int`` must not
            # take the name of the built-in type a form means by it.
            {**enums, **_BUILT_IN_VARIABLE_TYPES},
            {},
            {},
            is_of_an_edit=is_of_an_edit,
        )

    def record_variable(self, name: str, value_type: type) -> None:
        self.declared[name] = value_type

    def record_output(self, step_id: str, value_type: Any) -> None:
        """What the step of this id answers, so a comparison with ``Output(id)`` reads its
        other side against that type, as one with a variable does."""
        if value_type is not None and value_type is not inspect.Parameter.empty:
            self.outputs[step_id] = value_type

    def find_declared_type(self, reference: Any) -> Any:
        """The type the other side of a comparison is read against, or None where this
        module cannot work it out.

        A plain operand carries its JSON type, so a comparison that does not read it
        against the reference beside it leaves a string where the builder wants an Enum
        member, and an ``int`` where the code holds a ``float``. ``Output`` with attributes
        and arithmetic are not worked out here: the first needs the field's type inside the
        answer, and the second has no one type of its own.
        """
        match reference:
            case Var():
                return self.declared.get(reference.name)
            case PassNumber():
                return int
            case LoopInput():
                return _build_keeping_type(self.loop.input_type)
            case LoopItem():
                return _build_keeping_type(self.loop.item_type)
            case Output(attributes=()):
                return self.outputs.get(reference.step_id)
            case Previous(reference=Output(attributes=()) as held):
                return self.outputs.get(held.step_id)
            case _:
                return None

    def find_item_type(self, items: Any) -> Any:
        """The type of each item of the list that a for each reads."""
        match get_args(remove_metadata(self.find_declared_type(items))):
            case (item_type, held) if held is Ellipsis:
                return item_type
            case _:
                return None

    def get_function(self, name: str, place: str) -> Callable[..., object]:
        found = self.functions.get(name)
        if found is None:
            raise InvalidWorkflowError(place, f"this server installs no step named {name!r}")
        return found

    def get_variable_type(self, name: str, place: str) -> type:
        found = self.variable_types.get(name)
        if found is _AMBIGUOUS:
            raise InvalidWorkflowError(
                place,
                f"more than one step module of this server defines an Enum named {name!r}, "
                "so a form cannot say which one it means",
            )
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


def _list_step_enums(modules: Iterable[str]) -> dict[str, type]:
    """Every enum a step module defines, which is what the fluent API accepts as a
    variable's type (``tz_ps_workflow._step_definition.is_step_enum``). A signature of an
    installed step need not name it, and the builder takes it either way."""
    found: dict[str, type] = {}
    for module in dict.fromkeys(modules):
        for held in vars(sys.modules[module]).values():
            if isinstance(held, type) and issubclass(held, Enum) and held.__module__ == module:
                _record_step_enum(found, held)
    return found


def _record_step_enum(found: dict[str, type], held: type) -> None:
    """A form names a variable's type by its class name alone, so two enums of one name
    cannot be told apart. The name binds to neither, and ``get_variable_type`` refuses it,
    rather than binding to whichever signature this server read last."""
    name = held.__name__
    if found.setdefault(name, held) is not held:
        found[name] = _AMBIGUOUS


@dataclass(frozen=True)
class _AnnotatedParameters:
    """What each argument of one step is annotated with. A name the signature does not
    hold is an entry of its ``**`` parameter."""

    by_name: Mapping[str, Any]
    entry_type: Any
    input_type: Any
    answer_type: Any
    """What the step answers, which a comparison with ``Output(id)`` is read against."""
    after_the_input: Sequence[inspect.Parameter]
    """The parameters after the first that a keyword cannot carry: a positional-only one,
    and the ``*`` one."""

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
        return cls(hints, entry, first, hints.get("return"), _list_positional(parameters[1:]))

    def find(self, name: str) -> Any:
        return self.by_name.get(name, self.entry_type)

    def holds_many(self, name: str) -> bool:
        """Whether the name is the step's ``*`` parameter, whose argument is a list."""
        return any(
            held.name == name and held.kind is inspect.Parameter.VAR_POSITIONAL
            for held in self.after_the_input
        )

    def read_positional_arguments(self, keywords: dict[str, Any]) -> list[Any]:
        """The arguments the call cannot pass by keyword, taken out of ``keywords`` in the
        signature's own order. The form writes every argument after the input as a keyword,
        so a positional-only parameter and a ``*`` one arrive here."""
        taken: list[Any] = []
        for parameter in self.after_the_input:
            if parameter.name not in keywords:
                break
            held = keywords.pop(parameter.name)
            if parameter.kind is inspect.Parameter.VAR_POSITIONAL:
                taken.extend(held)
            else:
                taken.append(held)
        return taken


def _list_positional(parameters: Sequence[inspect.Parameter]) -> list[inspect.Parameter]:
    """The parameters after the input that an argument cannot reach by keyword, in order.

    A positional-only parameter is one. Where the step takes a ``*`` parameter, every
    parameter up to it is another, because a positional argument cannot follow a keyword
    one.
    """
    variadic = next(
        (
            index
            for index, held in enumerate(parameters)
            if held.kind is inspect.Parameter.VAR_POSITIONAL
        ),
        None,
    )
    if variadic is None:
        return [held for held in parameters if held.kind is inspect.Parameter.POSITIONAL_ONLY]
    return [
        held
        for held in parameters[: variadic + 1]
        if held.kind is not inspect.Parameter.KEYWORD_ONLY
    ]


def _build_value(given: JsonValue, annotation: Any, place: str, catalog: _StepCatalog) -> Any:
    _validate_encodable(given, place)
    return _build_nested_value(given, annotation, place, catalog)


def _build_nested_value(
    given: JsonValue, annotation: Any, place: str, catalog: _StepCatalog
) -> Any:
    """A ``$`` marker is a reference, a change or a condition; anything else is a plain
    value, turned back by ``annotation``.

    Answers ``Any``: what a JSON value becomes is not known until it is read, and the
    builder is what checks it.
    """
    if isinstance(given, dict):
        marked = _find_marker(given, place)
        if marked is not None:
            return _build_marked_value(marked, given, place, catalog)
    return _build_plain_value(given, annotation, place)


def _validate_encodable(given: JsonValue, place: str) -> None:
    """JSON can carry a lone surrogate, such as ``"\\ud800"``, which UTF-8 cannot encode, so
    a module holding it could be neither stored nor answered."""
    held: list[JsonValue] = [given]
    while held:
        value = held.pop()
        if isinstance(value, dict):
            held.extend(value.keys())
            held.extend(value.values())
        elif isinstance(value, list):
            held.extend(value)
        elif isinstance(value, str) and not _is_encodable(value):
            raise InvalidWorkflowError(place, "this value holds text that UTF-8 cannot encode")


def _is_encodable(text: str) -> bool:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _find_marker(given: Mapping[str, JsonValue], place: str) -> str | None:
    marked = [key for key in given if key.startswith("$")]
    if not marked:
        return None
    if len(marked) > 1 or (len(given) > 1 and marked[0] != "$output"):
        raise InvalidWorkflowError(
            place, f"{sorted(given)} is neither one marked value nor a plain object"
        )
    return marked[0]


def _build_marked_value(
    marker: str, given: Mapping[str, JsonValue], place: str, catalog: _StepCatalog
) -> Any:
    match marker:
        case "$var" | "$param":
            return _build_variable_read(marker, given, place, catalog)
        case "$output":
            return _build_output(given, place)
        case "$loop_input":
            return LoopInput()
        case "$loop_item":
            return LoopItem()
        case "$pass_number":
            return PassNumber()
        case "$previous":
            held = _build_nested_value(given["$previous"], None, place, catalog)
            return _build_part(lambda: Previous(held), place)
        case "$abs":
            value = _build_nested_value(given["$abs"], None, place, catalog)
            return _build_part(lambda: Absolute(value), place)
        case "$subtract" | "$divide":
            left, right = _build_operands(given[marker], place, catalog)
            return _build_part(lambda: _OPERANDS[marker](left, right), place)
        case "$set" | "$add" | "$scale":
            change = _CHANGES[marker]
            return change(_build_nested_value(given[marker], change.operand_type, place, catalog))
        case "$compare":
            return _build_comparison(given["$compare"], place, catalog)
        case "$all" | "$any":
            joined = _build_joined(given[marker], place, catalog)
            return _build_part(lambda: All(*joined) if marker == "$all" else AnyOf(*joined), place)
        case "$not":
            held = _build_nested_value(given["$not"], None, place, catalog)
            return _build_part(lambda: Not(held), place)
        case _:
            raise InvalidWorkflowError(place, f"this server does not know the marker {marker!r}")


def _build_variable_read(
    marker: str, given: Mapping[str, JsonValue], place: str, catalog: _StepCatalog
) -> Var:
    """A function reads its parameters alone, and the workflow its variables alone, so each
    marker reads back as the one it was written with."""
    if catalog.is_in_function and marker == "$var":
        raise InvalidWorkflowError(
            place, "a step of a function reads one of its parameters, as {'$param': <name>}"
        )
    if not catalog.is_in_function and marker == "$param":
        raise InvalidWorkflowError(
            place, "'$param' reads a parameter of a function, and this is outside every function"
        )
    return Var(_read_text(given[marker], place))


def _build_part(build: Callable[[], Any], place: str) -> Any:
    """A marker's own constructor checks its operands, and that refusal belongs to the
    place in the form, as a builder call's does."""
    try:
        return build()
    except ValueError as refusal:
        raise InvalidWorkflowError(place, str(refusal)) from refusal


def _build_output(given: Mapping[str, JsonValue], place: str) -> Output:
    """``attributes`` is the one key an output takes beside the marker, and a key beside
    those two is refused rather than dropped."""
    held = set(given) - {"$output", "attributes"}
    if held:
        raise InvalidWorkflowError(
            place, f"an output holds '$output' and 'attributes', and {sorted(held)} is neither"
        )
    attributes = given.get("attributes", [])
    if not isinstance(attributes, list):
        raise InvalidWorkflowError(place, "the attributes of an output are a list")
    return Output(
        _read_text(given["$output"], place),
        tuple(_read_text(name, place) for name in attributes),
    )


def _build_operands(given: JsonValue, place: str, catalog: _StepCatalog) -> tuple[Any, Any]:
    if not isinstance(given, list) or len(given) != 2:
        raise InvalidWorkflowError(place, "arithmetic of two operands holds a list of two")
    left, right = (_build_nested_value(side, None, place, catalog) for side in given)
    return left, right


def _build_comparison(given: JsonValue, place: str, catalog: _StepCatalog) -> Comparison:
    if not isinstance(given, dict) or set(given) != {"left", "operator", "right"}:
        raise InvalidWorkflowError(
            place, "a comparison holds 'left', 'operator' and 'right', and nothing else"
        )
    operator = _read_operator(given["operator"], place)
    left = _build_nested_value(given["left"], None, place, catalog)
    right = _build_nested_value(given["right"], None, place, catalog)
    left, right = _read_against_each_other(left, right, given, place, catalog)
    built: Comparison = _build_part(lambda: Comparison(left, operator, right), place)
    return built


def _read_against_each_other(
    left: Any,
    right: Any,
    given: Mapping[str, JsonValue],
    place: str,
    catalog: _StepCatalog,
) -> tuple[Any, Any]:
    """A comparison carries no annotation, so a side compared with a variable is read
    against that variable's own type. The form writes an Enum member as its value, and
    ``policy == 'continue'`` is not ``policy == OnInfeasible.CONTINUE``: a plain Enum
    compares equal to neither its value nor another member.
    """
    held = catalog.find_declared_type(left)
    if held is not None:
        return left, _build_nested_value(given["right"], held, f"{place}.right", catalog)
    held = catalog.find_declared_type(right)
    if held is not None:
        return _build_nested_value(given["left"], held, f"{place}.left", catalog), right
    return left, right


def _read_operator(given: JsonValue, place: str) -> ComparisonOperator:
    """The generator writes the operator into the module's text, so a string from the
    document that is not one of the six would put code into a stored workflow. #817 says
    the HTTP API accepts no code to run."""
    operator = _read_text(given, place)
    if operator not in _COMPARISON_OPERATORS:
        raise InvalidWorkflowError(
            place,
            f"{operator!r} is not a comparison operator; it is one of "
            f"{sorted(_COMPARISON_OPERATORS)}",
        )
    return operator  # type: ignore[return-value]


def _build_joined(given: JsonValue, place: str, catalog: _StepCatalog) -> list[Any]:
    if not isinstance(given, list):
        raise InvalidWorkflowError(place, "a joined condition holds a list of conditions")
    return [_build_nested_value(held, None, place, catalog) for held in given]


def _read_text(given: JsonValue, place: str) -> str:
    if not isinstance(given, str):
        raise InvalidWorkflowError(place, f"{given!r} is not a name")
    return given


class _KeepsLiterals:
    """Marks a type, as its ``Annotated`` metadata, under which a literal that the builder
    takes is left as it was given: 1 stays 1 where the type is ``float``."""


def _build_keeping_type(annotation: Any) -> Any:
    return None if annotation is None else Annotated[annotation, _KeepsLiterals]


def _is_kept(given: JsonValue, annotation: Any) -> bool:
    if _KeepsLiterals not in getattr(annotation, "__metadata__", ()):
        return False
    try:
        validate_value_type(given, remove_metadata(annotation), "the value")
    except TypeMismatchError:
        return False
    return True


def _build_plain_value(given: JsonValue, annotation: Any, place: str) -> Any:
    """Nothing is guessed from the JSON type: the annotation decides. A member of a union
    that holds the value as it stands wins, and an annotation under which two members would
    each convert the value is refused rather than picked between."""
    if annotation is None or annotation is inspect.Parameter.empty:
        return given
    if _is_kept(given, annotation):
        return given
    members = [member for member in _list_union_members(annotation) if member is not type(None)]
    if any(_holds_the_value(member, given) for member in members):
        return given
    built = [_build_conversion(given, member) for member in members]
    answered = [held.value for held in built if held.is_converted]
    if len(answered) > 1:
        raise InvalidWorkflowError(
            place,
            f"{given!r} could be read as more than one of {_build_description(members)}, so this "
            "server will not choose; the fluent API takes such a value directly",
        )
    return answered[0] if answered else given


def _holds_the_value(annotation: Any, given: JsonValue) -> bool:
    """Whether the annotation already reads the JSON value as it stands, so no other member
    of a union may convert it. ``int | float`` given a whole number keeps the integer, where
    ``float`` alone still reads 20 as 20.0.

    ``Any`` holds every value, and `isinstance` refuses it as a second argument. A
    parameterized member is asked about its origin, so ``list[str]`` holds a JSON list. The
    four shapes ``_build_conversion`` converts never hold their JSON form: an Enum, a model,
    a tuple, and a list of models.
    """
    annotation = remove_metadata(annotation)
    if annotation is Any:
        return True
    held = get_origin(annotation) or annotation
    if not isinstance(held, type):
        return False
    if _is_convertible(annotation):
        return False
    if not isinstance(given, held):
        return False
    # The whole value, not its container alone: for ``list[str] | list[ComponentId]`` a
    # list of models would otherwise reach the builder as the dicts the form wrote.
    return _validate_strictly(given, annotation).is_converted


def _is_convertible(annotation: Any) -> bool:
    """Whether a JSON value under this annotation reads back as something other than
    itself: an Enum member, a model, a tuple, or a container that holds one of those. A
    ``dict[str, OnInfeasible]`` is such a container, where the form writes each member as
    its value."""
    annotation = remove_metadata(annotation)
    if isinstance(annotation, type) and issubclass(annotation, Enum | BaseModel):
        return True
    origin = get_origin(annotation)
    if origin is tuple:
        return True
    if origin in _CONTAINER_ORIGINS:
        return any(_is_convertible(argument) for argument in get_args(annotation))
    return False


def _list_union_members(annotation: Any) -> list[Any]:
    annotation = remove_metadata(annotation)
    if get_origin(annotation) in _UNION_ORIGINS:
        return [
            member for argument in get_args(annotation) for member in _list_union_members(argument)
        ]
    return [annotation]


def _build_description(members: Sequence[Any]) -> str:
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
    annotation = remove_metadata(annotation)
    if isinstance(annotation, type) and issubclass(annotation, Enum):
        return _build_member(given, annotation)
    if _is_convertible(annotation):
        return _validate(given, annotation)
    if annotation is float and isinstance(given, int) and not isinstance(given, bool):
        return _build_float(given)
    return _Converted(False)


def _build_float(given: int) -> _Converted:
    """A whole number above 2**53 has no float of its own value, and Python compares an
    int with a float exactly, so converting one could flip a comparison."""
    try:
        converted = float(given)
    except OverflowError:
        # Outside the float range. Not converted, so the builder refuses it at its place.
        return _Converted(False)
    if converted != given:
        return _Converted(False)
    return _Converted(True, converted)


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


def _validate_strictly(given: JsonValue, annotation: Any) -> _Converted:
    """Whether the annotation reads the value with no coercion of its own, so a list whose
    members the annotation would have to convert does not count as held."""
    try:
        return _Converted(True, TypeAdapter(annotation).validate_python(given, strict=True))
    except ValidationError:
        return _Converted(False)


@dataclass(frozen=True)
class GraphReplay:
    """Builds the nodes and the values of an edit against a workflow that stands, where
    ``build_workflow`` reads the same shapes against the form that holds them. ``function`` is
    the one whose steps the edit changes, or None for the steps of the workflow, and
    ``loop_id`` the innermost loop around the change, or None outside every loop."""

    catalog: _StepCatalog

    @classmethod
    def build(
        cls, graph: WorkflowGraph, function: FunctionDefinition | None, loop_id: str | None
    ) -> GraphReplay:
        catalog = _StepCatalog.build(is_of_an_edit=True)
        # An operation can leave a function before one that it calls, or in a cycle of calls.
        for held in list_functions_in_call_order(graph, allows_cycles=True):
            parameters = {parameter.name: parameter.value_type for parameter in held.parameters}
            with catalog.set_function_scope(parameters):
                _record_outputs(catalog, held.steps, next(iter(parameters.values()), None))
                result_type = catalog.find_declared_type(held.result)
            catalog.record_function(held.name, parameters, result_type)
        for variable in graph.variables:
            catalog.record_variable(variable.name, variable.value_type)
        _record_outputs(catalog, graph.steps, None)
        if function is not None:
            catalog.start_function(
                {parameter.name: parameter.value_type for parameter in function.parameters}
            )
        if loop_id is not None:
            catalog.start_loop(loop_id)
        return cls(catalog)

    def build_node(self, node: WorkflowNode, place: str, above: object) -> Branch:
        """The node alone in a block, which holds a read by position for where it goes.
        ``above`` is what flows in there."""
        block = Branch()
        # As ``_replay_block`` gives the first node of a loop's body its type.
        is_first = isinstance(above, LoopInput)
        given = self.catalog.loop.input_type if is_first else self.catalog.find_declared_type(above)
        _replay_node(block, node, self.catalog, place, given)
        return block

    def build_value(self, given: JsonValue, annotation: Any, place: str) -> Any:
        return _build_value(given, annotation, place, self.catalog)

    def build_stop_value(self, given: JsonValue, place: str) -> Any:
        return _build_stop_value(given, place, self.catalog)

    def build_step_input(
        self, function: Callable[..., object], given: JsonValue, place: str
    ) -> Any:
        annotations = _build_annotated_parameters(function, place)
        return _build_value(given, annotations.input_type, place, self.catalog)

    def build_step_keyword(self, call: StepCall, name: str, given: JsonValue, place: str) -> Any:
        annotations = _build_annotated_parameters(call.function, place)
        return _build_named_keyword(call.step_id, given, annotations, name, place, self.catalog)

    def build_call_argument(
        self, function_name: str, name: str, given: JsonValue, place: str
    ) -> Any:
        parameters = self.catalog.function_parameters.get(function_name, {})
        return _build_value(given, parameters.get(name), place, self.catalog)

    def build_variables(
        self, workflow_name: str, variables: Sequence[WorkflowVariable], place: str
    ) -> tuple[Variable, ...]:
        """In the order given, which need not put those with no default first."""
        built: list[Variable] = []
        for index, variable in enumerate(variables):
            alone = Workflow(workflow_name)
            _add_variable(alone, variable, self.catalog, f"{place}.{index}")
            built.extend(alone.variables)
        return tuple(built)

    def build_parameters(
        self, parameters: Sequence[WorkflowFunctionParameter], place: str
    ) -> tuple[Variable, ...]:
        body = FunctionBody()
        _add_parameters(body, parameters, self.catalog, place)
        return body.parameters

    def build_function(self, function: WorkflowFunction, place: str) -> FunctionBody:
        self.validate_function_name(function.name, f"{place}.name")
        return _build_function_body(function, self.catalog, place)

    def build_result(self, given: JsonValue, place: str) -> Reference:
        result = self.build_value(given, None, place)
        _run_builder_call(lambda: FunctionBody().set_result(result), place)
        return cast(Reference, result)

    def validate_function_name(self, name: str, place: str) -> None:
        # A function and a workflow take the same names.
        _run_builder_call(lambda: Workflow(name), place)


def _record_outputs(catalog: _StepCatalog, steps: Iterable[Step], given: Any) -> Any:
    """Records the type of each step as ``_replay_block`` does, and answers the last one's, or
    ``given``, the type of what the block gives its first node."""
    for step in steps:
        catalog.record_output(step.step_id, _record_inner_outputs(catalog, step, given))
        given = catalog.outputs.get(step.step_id)
    return given


def _record_inner_outputs(catalog: _StepCatalog, step: Step, given: Any) -> Any:
    """Answers the type of the step itself."""
    match step:
        case StepCall():
            return get_annotations(step.function).get("return")
        case CallStep():
            return catalog.function_results.get(step.function_name)
        case ConditionStep():
            then = _record_outputs(catalog, step.then, given)
            otherwise = _record_outputs(catalog, step.otherwise, given)
            return _find_common_type(then, otherwise)
        case LoopStep():
            with catalog.set_loop_scope(step.step_id, _LoopTypes(given)):
                _record_outputs(catalog, step.steps, given)
            return given
        case ForEachStep():
            is_named = not is_by_position(step.start)
            carried = catalog.find_declared_type(step.start) if is_named else given
            types = _LoopTypes(carried, catalog.find_item_type(step.items))
            with catalog.set_loop_scope(step.step_id, types):
                _record_outputs(catalog, step.steps, carried)
            return carried
