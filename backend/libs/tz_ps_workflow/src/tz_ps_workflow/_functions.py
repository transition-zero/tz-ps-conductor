from __future__ import annotations

import copy
from collections.abc import Iterator, Sequence
from inspect import Parameter
from typing import ClassVar, Final, Self

from tz_ps_conductor import Network
from tz_ps_workflow._blocks import StepBlock, validate_new_ids
from tz_ps_workflow._folder_ids import validate_step_ids_beside_folders
from tz_ps_workflow._graph import (
    CallStep,
    FunctionDefinition,
    Step,
    Variable,
    WorkflowGraph,
    iterate_graph_steps,
    iterate_steps,
)
from tz_ps_workflow._names import validate_variable_name, validate_workflow_name
from tz_ps_workflow._references import Reference, Var
from tz_ps_workflow._types import build_type_text, validate_variable_type
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    DuplicateFunctionError,
    DuplicateStepError,
    DuplicateVariableError,
    MissingFunctionResultError,
    RecursiveFunctionError,
    ReservedNameError,
    UnknownArgumentError,
    UnknownFunctionError,
    UnsupportedValueError,
    UnsupportedVariableTypeError,
    VariableOrderError,
    locate_refusal,
)

RUN_FUNCTION_NAME: Final = "run_function"


class FunctionBody(StepBlock):
    """A step that names no input and comes first reads the first parameter when that
    parameter holds a ``Network``."""

    _first_input: ClassVar[Reference | None] = None

    def __init__(self) -> None:
        self._parameters: tuple[Variable, ...] = ()
        self._steps: tuple[Step, ...] = ()
        self._result: Reference | None = None

    def add_parameter(
        self, name: str, value_type: type, *, default: object = Parameter.empty
    ) -> Self:
        """``value_type`` is a type a variable takes, or ``Network``."""
        parameter = Variable(name, value_type, default)
        _validate_parameter(self._parameters, parameter)
        self._parameters = (*self._parameters, copy.deepcopy(parameter))
        return self

    @property
    def parameters(self) -> tuple[Variable, ...]:
        return self._parameters

    def set_result(self, result: Reference, /) -> Self:
        if not isinstance(result, Reference):
            raise UnsupportedValueError(
                f"the result of a function reads a step's output or a parameter, and {result!r} "
                "reads neither"
            )
        self._result = result
        return self

    def build_definition(self, name: str) -> FunctionDefinition:
        if self._result is None:
            raise MissingFunctionResultError(f"the function {name!r} gives no result")
        return FunctionDefinition(name, self._parameters, self._steps, self._result)

    def find_input_for_the_next_step(self) -> Reference | None:
        if self._steps:
            return super().find_input_for_the_next_step()
        first = self._parameters[0] if self._parameters else None
        return Var(first.name) if first is not None and first.value_type is Network else None

    def _list_steps(self) -> tuple[Step, ...]:
        return self._steps

    def _add_built_step(self, step: Step) -> None:
        validate_new_ids("the function body", self._steps, step)
        validate_step_ids_beside_folders((step,), "a function", "a call")
        self._steps = (*self._steps, step)


def validate_new_function_name(graph: WorkflowGraph, name: str) -> None:
    validate_workflow_name(name)
    if graph.find_function(name) is not None:
        raise DuplicateFunctionError(f"the workflow {graph.name!r} already has a function {name!r}")


def build_function_graph(graph: WorkflowGraph, function: FunctionDefinition) -> WorkflowGraph:
    validate_new_function_name(graph, function.name)
    return WorkflowGraph(graph.name, graph.variables, graph.steps, (*graph.functions, function))


def validate_functions(graph: WorkflowGraph) -> None:
    """A function calls only a function before it, so no function calls itself, through
    another or not."""
    _validate_unique_ids(graph)
    known: set[str] = set()
    for function in graph.functions:
        for call in iterate_function_calls(function.steps):
            with locate_refusal(call.step_id):
                _validate_called(function, call, known)
        known.add(function.name)
    for call in iterate_function_calls(graph.steps):
        with locate_refusal(call.step_id):
            get_function(graph, call)


def get_function(graph: WorkflowGraph, call: CallStep) -> FunctionDefinition:
    function = graph.find_function(call.function_name)
    if function is None:
        raise UnknownFunctionError(
            f"the call {call.step_id!r} names the function {call.function_name!r}, which the "
            f"workflow {graph.name!r} does not define"
        )
    return function


def find_call_input_parameter(function: FunctionDefinition) -> Variable | None:
    first = function.parameters[0] if function.parameters else None
    return first if first is not None and first.value_type is Network else None


def list_call_arguments(
    function: FunctionDefinition, call: CallStep
) -> list[tuple[Variable, object]]:
    """Each parameter that the call gives a value, in the order of the parameters, the input
    included."""
    given = dict(call.arguments)
    for name in given:
        if not any(parameter.name == name for parameter in function.parameters):
            with locate_refusal(call.step_id, name):
                raise UnknownArgumentError(
                    f"the call {call.step_id!r} gives {name!r}, which is no parameter of the "
                    f"function {function.name!r}"
                )
    input_parameter = find_call_input_parameter(function)
    if input_parameter is not None and input_parameter.name not in given and call.input is not None:
        given[input_parameter.name] = call.input
    return [
        (parameter, given[parameter.name])
        for parameter in function.parameters
        if parameter.name in given
    ]


def iterate_function_calls(steps: Sequence[Step]) -> Iterator[CallStep]:
    return (step for step in iterate_steps(steps) if isinstance(step, CallStep))


def list_functions_in_call_order(
    graph: WorkflowGraph, *, allows_cycles: bool = False
) -> list[FunctionDefinition]:
    """Each function after those it calls, and otherwise as the graph holds them. Functions
    that call each other have no such order. An operation of an edit can leave some until a
    later one ends it, so a read of a graph between two operations sends ``allows_cycles``, and
    they then keep the order of the graph. The builder refuses a function that calls itself
    directly."""
    pending = list(graph.functions)
    listed: list[FunctionDefinition] = []
    while pending:
        waiting = {function.name for function in pending}
        ready = next(
            (
                function
                for function in pending
                if not _list_called_names(function) & (waiting - {function.name})
            ),
            None,
        )
        if ready is None:
            if not allows_cycles:
                raise _build_cycle_refusal(pending)
            ready = pending[0]
        pending.remove(ready)
        listed.append(ready)
    return listed


def _list_called_names(function: FunctionDefinition) -> set[str]:
    return {call.function_name for call in iterate_function_calls(function.steps)}


def _build_cycle_refusal(waiting: Sequence[FunctionDefinition]) -> RecursiveFunctionError:
    """Each of ``waiting`` calls another of them, so a walk from any one comes to a cycle."""
    by_name = {function.name: function for function in waiting}
    walked: dict[str, CallStep] = {}
    name = waiting[0].name
    while name not in walked:
        walked[name] = next(
            call
            for call in iterate_function_calls(by_name[name].steps)
            if call.function_name != name and call.function_name in by_name
        )
        name = walked[name].function_name
    names = list(walked)
    cycle = names[names.index(name) :]
    called = [
        f"{caller!r} calls {walked[caller].function_name!r} in {walked[caller].step_id!r}"
        for caller in cycle
    ]
    refusal = RecursiveFunctionError(
        f"the functions {_build_list_text([repr(caller) for caller in cycle])} call each other: "
        f"{_build_list_text(called)}; a function may not call itself, through another function "
        "or not"
    )
    refusal.step_id = walked[cycle[0]].step_id
    return refusal


def _build_list_text(parts: Sequence[str]) -> str:
    return f"{', '.join(parts[:-1])} and {parts[-1]}"


def _validate_called(function: FunctionDefinition, call: CallStep, known: set[str]) -> None:
    if call.function_name == function.name:
        raise RecursiveFunctionError(
            f"the function {function.name!r} calls itself in {call.step_id!r}, and a function "
            "may not call itself"
        )
    if call.function_name not in known:
        raise UnknownFunctionError(
            f"the call {call.step_id!r} in the function {function.name!r} names "
            f"{call.function_name!r}, which no function before it defines; a function calls "
            "only a function that comes before it, so no function calls itself"
        )


def _validate_unique_ids(graph: WorkflowGraph) -> None:
    held: set[str] = set()
    for step in iterate_graph_steps(graph):
        if step.step_id in held:
            with locate_refusal(step.step_id):
                raise DuplicateStepError(
                    f"the workflow {graph.name!r} already has a step {step.step_id!r} in it or "
                    "in one of its functions"
                )
        held.add(step.step_id)


def _validate_parameter(held: tuple[Variable, ...], parameter: Variable) -> None:
    validate_variable_name(parameter.name)
    if parameter.name == "id":
        raise ReservedNameError(
            f"the parameter name 'id' is the keyword that {RUN_FUNCTION_NAME} takes"
        )
    if any(other.name == parameter.name for other in held):
        raise DuplicateVariableError(f"the function already has a parameter {parameter.name!r}")
    if parameter.value_type is not Network:
        _validate_parameter_type(parameter)
    with_default = next((other for other in held if other.has_default), None)
    if with_default is not None and not parameter.has_default:
        raise VariableOrderError(
            f"the parameter {parameter.name!r} has no default, so it must come before "
            f"{with_default.name!r}, which has one"
        )
    if parameter.has_default:
        place = f"the default of the parameter {parameter.name!r}"
        validate_plain_value(parameter.default, place)
        validate_value_type(parameter.default, parameter.value_type, place)


def _validate_parameter_type(parameter: Variable) -> None:
    try:
        validate_variable_type(parameter.name, parameter.value_type)
    except UnsupportedVariableTypeError:
        raise UnsupportedVariableTypeError(
            f"the parameter {parameter.name!r} has the type "
            f"{build_type_text(parameter.value_type)}; a parameter holds a bool, int, float, "
            "str, an Enum that a step module defines, or a Network"
        ) from None
