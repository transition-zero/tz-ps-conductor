from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Final, TypeAlias, get_args, get_origin

from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._condition_types import ConditionScope, validate_condition_types
from tz_ps_workflow._expressions import validate_call_expressions
from tz_ps_workflow._frameworks import (
    holds_network,
    holds_network_or_network_ref,
    is_other_framework,
)
from tz_ps_workflow._functions import get_function, list_call_arguments
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    Loop,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._loops import LoopResult, OnLimit
from tz_ps_workflow._references import Reference, Var
from tz_ps_workflow._scopes import Scope, TypedValue
from tz_ps_workflow._step_definition import is_recorded_step
from tz_ps_workflow._type_code import validate_writable_type
from tz_ps_workflow._types import build_type_text, get_return_type, is_assignable
from tz_ps_workflow._values import validate_value_type
from tz_ps_workflow.errors import (
    FrameworkMismatchError,
    MissingArgumentError,
    TypeMismatchError,
    UndeclaredFrameworkError,
    locate_refusal,
)

ReceivedFrameworks: TypeAlias = tuple[tuple[str, str], ...]

# The framework of a function's network parameter. No process registers it, so a check that
# needs a framework reads the syntax alone, and a call gives the framework of its own input.
ANY_FRAMEWORK: Final = "*"


def validate_graph(graph: WorkflowGraph) -> None:
    _GraphCheck(graph).validate()


@dataclass(frozen=True)
class LoopTypes:
    """By the id of each loop, the type that it passes from pass to pass, the type that it
    gives, and for a loop over a list, the type of one item. ``calls`` holds the type that
    each call gives, by its id, and ``results`` the type of each function's result, by name."""

    passed: Mapping[str, object]
    outputs: Mapping[str, object]
    items: Mapping[str, object]
    calls: Mapping[str, object]
    results: Mapping[str, object]


def build_loop_types(graph: WorkflowGraph) -> LoopTypes:
    check = _GraphCheck(graph)
    check.validate()
    results = {name: result.value_type for name, result in check.function_results.items()}
    return LoopTypes(
        check.loop_types, check.loop_outputs, check.item_types, check.call_outputs, results
    )


def build_received_frameworks(graph: WorkflowGraph) -> dict[str, ReceivedFrameworks]:
    """For each step call, by id, each argument that holds a network of a declared framework,
    as the name of its parameter and the framework."""
    check = _GraphCheck(graph)
    check.validate()
    return check.received_frameworks


class _GraphCheck:
    def __init__(self, graph: WorkflowGraph) -> None:
        self._graph = graph
        self.loop_types: dict[str, object] = {}
        self.loop_outputs: dict[str, object] = {}
        self.item_types: dict[str, object] = {}
        self.received_frameworks: dict[str, ReceivedFrameworks] = {}
        self.call_outputs: dict[str, object] = {}
        self.function_results: dict[str, TypedValue] = {}

    def validate(self) -> None:
        for function in self._graph.functions:
            self.function_results[function.name] = self._validate_function(function)
        self._validate_block(Scope(self._graph), self._graph.steps, TypedValue(None))

    def _validate_function(self, function: FunctionDefinition) -> TypedValue:
        scope = Scope(_build_function_scope_graph(function))
        for step in function.steps:
            scope = scope.build_with_output(step.step_id, self._validate_step(scope, step))
        place = f"the result of the function {function.name!r}"
        result = scope.get_reference_value(function.result, place)
        validate_writable_type(result.value_type, place)
        return result

    def _validate_block(self, scope: Scope, steps: Sequence[Step], given: TypedValue) -> TypedValue:
        """What the block gives: its last step's output, or ``given`` when it is empty."""
        for step in steps:
            given = self._validate_step(scope, step)
            scope = scope.build_with_output(step.step_id, given)
        return given

    def _validate_step(self, scope: Scope, step: Step) -> TypedValue:
        if isinstance(step, StepCall):
            return self._validate_step_call(scope, step)
        if isinstance(step, LoopStep):
            return self._validate_loop_step(scope, step)
        if isinstance(step, ForEachStep):
            return self._validate_for_each_step(scope, step)
        if isinstance(step, CallStep):
            return self._validate_call_step(scope, step)
        return self._validate_condition_step(scope, step)

    def _validate_call_step(self, scope: Scope, call: CallStep) -> TypedValue:
        with locate_refusal(call.step_id):
            function = get_function(self._graph, call)
            frameworks = _validate_call_arguments(scope, function, call)
            result = self.function_results[function.name]
        self.call_outputs[call.step_id] = result.value_type
        if not holds_network_or_network_ref(result.value_type):
            return result
        return TypedValue(result.value_type, _find_result_framework(call, function, frameworks))

    def _validate_step_call(self, scope: Scope, call: StepCall) -> TypedValue:
        with locate_refusal(call.step_id):
            _validate_reference_arguments(scope, call)
            received = _list_received_frameworks(scope, call)
            validate_call_expressions(call, dict(received))
            output = _build_call_output(call, received)
        self.received_frameworks[call.step_id] = received
        return output

    def _validate_condition_step(self, scope: Scope, step: ConditionStep) -> TypedValue:
        with locate_refusal(step.step_id):
            return self._validate_condition_parts(scope, step)

    def _validate_condition_parts(self, scope: Scope, step: ConditionStep) -> TypedValue:
        place = f"the condition of {step.step_id!r}"
        validate_condition_types(ConditionScope(scope, place), step.condition)
        given = _find_branch_input(scope, step)
        then = self._validate_block(scope, step.then, given)
        otherwise = self._validate_block(scope, step.otherwise, given)
        if then.value_type != otherwise.value_type:
            raise TypeMismatchError(
                f"the condition {step.step_id!r} gives {build_type_text(then.value_type)} from "
                f"then and {build_type_text(otherwise.value_type)} from otherwise, and both "
                "branches must give one type"
            )
        _validate_branch_frameworks(step.step_id, then, otherwise)
        return then

    def _validate_loop_step(self, scope: Scope, step: LoopStep) -> TypedValue:
        with locate_refusal(step.step_id):
            return self._validate_loop_parts(scope, step)

    def _validate_loop_parts(self, scope: Scope, step: LoopStep) -> TypedValue:
        start = _validate_loop_start(scope, step)
        with locate_refusal(step.step_id, "max_passes"):
            _validate_max_passes(scope, step)
        self.loop_types[step.step_id] = start.value_type
        loop_check = _LoopCheck(step.step_id, start, _list_recorded_step_ids(step))
        last = self._validate_body(scope.build_body_scope(start, None), step, loop_check)
        loop_check.validate_last(last)
        output = _build_loop_output(step, start)
        self.loop_outputs[step.step_id] = output.value_type
        return output

    def _validate_for_each_step(self, scope: Scope, step: ForEachStep) -> TypedValue:
        with locate_refusal(step.step_id):
            return self._validate_for_each_parts(scope, step)

    def _validate_for_each_parts(self, scope: Scope, step: ForEachStep) -> TypedValue:
        """A pass gives the output of its last step, and the loop gives the last pass's."""
        with locate_refusal(step.step_id, "start"):
            start = _validate_loop_start(scope, step)
        with locate_refusal(step.step_id, "items"):
            item = _get_item(scope, step)
        self.loop_types[step.step_id] = start.value_type
        self.loop_outputs[step.step_id] = start.value_type
        self.item_types[step.step_id] = item.value_type
        last = self._validate_block(scope.build_body_scope(start, item), step.steps, start)
        _LoopCheck(step.step_id, start, frozenset()).validate_last(last)
        return start

    def _validate_body(self, scope: Scope, loop: LoopStep, loop_check: _LoopCheck) -> TypedValue:
        """What the next pass reads: the last step's output, or the loop's own input."""
        last = loop_check.start
        for item in loop.body:
            if isinstance(item, FinishCheck):
                loop_check.validate_finish_check(scope, item)
            else:
                last = self._validate_step(scope, item)
                scope = scope.build_with_output(item.step_id, last)
        return last


def _build_function_scope_graph(function: FunctionDefinition) -> WorkflowGraph:
    parameters = tuple(
        replace(parameter, framework=ANY_FRAMEWORK)
        if holds_network(parameter.value_type)
        else parameter
        for parameter in function.parameters
    )
    return replace(function.build_graph(), variables=parameters)


def _find_result_framework(
    call: CallStep, function: FunctionDefinition, received: ReceivedFrameworks
) -> str | None:
    """A function that returns one of its parameters gives the framework of that argument;
    otherwise the networks the call passes must share one framework."""
    if isinstance(function.result, Var):
        return dict(received).get(function.result.name)
    return _find_one_framework(call.step_id, received)


def _validate_call_arguments(
    scope: Scope, function: FunctionDefinition, call: CallStep
) -> ReceivedFrameworks:
    """The framework of each network that the call passes, by parameter, in the order of the
    parameters."""
    given = list_call_arguments(function, call)
    given_names = {parameter.name for parameter, _ in given}
    for parameter in function.parameters:
        if parameter.name not in given_names and not parameter.has_default:
            with locate_refusal(call.step_id, parameter.name):
                raise MissingArgumentError(
                    f"the call {call.step_id!r} gives the parameter {parameter.name!r} of the "
                    f"function {function.name!r} no value, and it has no default"
                )
    frameworks = []
    for parameter, value in given:
        with locate_refusal(call.step_id, parameter.name):
            place = f"call {call.step_id!r}, argument {parameter.name!r},"
            if isinstance(value, Reference):
                source = scope.get_reference_value(value, place)
                _validate_reference_type(source.value_type, parameter.value_type, f"{place} reads")
                if source.framework is not None:
                    frameworks.append((parameter.name, source.framework))
            else:
                validate_value_type(value, parameter.value_type, place)
    return tuple(frameworks)


@dataclass(frozen=True)
class _LoopCheck:
    loop_id: str
    start: TypedValue
    recorded: frozenset[str]

    def validate_last(self, last: TypedValue) -> None:
        place = f"the last step of the loop {self.loop_id!r} gives"
        _validate_loop_value(last.value_type, self.start.value_type, place)
        self._validate_framework(last, "the last step of its body gives")

    def validate_finish_check(self, scope: Scope, check: FinishCheck) -> None:
        place = f"the stop condition of the loop {self.loop_id!r}"
        validate_condition_types(ConditionScope(scope, place, self.recorded), check.condition)
        if isinstance(check.value, Reference):
            self._validate_stop_reference(scope, check.value)
        else:
            self._validate_stop_literal(check.value)

    @property
    def _stop_value_place(self) -> str:
        return f"the stop value of the loop {self.loop_id!r}"

    def _validate_stop_reference(self, scope: Scope, reference: Reference) -> None:
        given = scope.get_reference_value(reference, self._stop_value_place)
        _validate_loop_value(
            given.value_type, self.start.value_type, f"{self._stop_value_place} reads"
        )
        self._validate_framework(given, "its stop value reads")

    def _validate_stop_literal(self, value: object) -> None:
        validate_value_type(value, self.start.value_type, self._stop_value_place)
        self._validate_framework(TypedValue(type(value)), "its stop value gives")

    def _validate_framework(self, given: TypedValue, part: str) -> None:
        if not holds_network_or_network_ref(given.value_type):
            return
        if is_other_framework(given.framework, self.start.framework):
            raise FrameworkMismatchError(
                f"the loop {self.loop_id!r} starts with {_build_network_text(self.start)}, and "
                f"{part} {_build_network_text(given)}; a loop keeps the framework of its start"
            )


def _validate_loop_start(scope: Scope, loop: Loop) -> TypedValue:
    place = f"the loop {loop.step_id!r}"
    start = scope.get_reference_value(loop.start, place)
    validate_writable_type(start.value_type, place)
    return start


def _list_recorded_step_ids(loop: LoopStep) -> frozenset[str]:
    calls = (step for step in loop.steps if isinstance(step, StepCall))
    return frozenset(call.step_id for call in calls if is_recorded_step(call.function))


def _build_loop_output(loop: LoopStep, start: TypedValue) -> TypedValue:
    if loop.on_limit is OnLimit.STOP:
        return start
    loop_type = start.value_type
    return TypedValue(LoopResult[loop_type], start.framework)  # type: ignore[valid-type]


def _validate_reference_arguments(scope: Scope, call: StepCall) -> None:
    for argument in iterate_bound_arguments(call):
        with locate_refusal(call.step_id, argument.key):
            place = call.build_argument_place(argument.name)
            if isinstance(argument.value, Reference):
                source = scope.get_reference_type(argument.value, place)
                _validate_reference_type(source, argument.annotation, f"{place} reads")
            elif isinstance(argument.value, AttributeChange):
                _validate_change_reference(scope, argument.value, place)


def _list_received_frameworks(scope: Scope, call: StepCall) -> ReceivedFrameworks:
    received = []
    for argument in iterate_bound_arguments(call):
        if isinstance(argument.value, Reference):
            place = call.build_argument_place(argument.name)
            framework = scope.get_reference_value(argument.value, place).framework
            if framework is not None:
                received.append((argument.name, framework))
    return tuple(received)


def _build_call_output(call: StepCall, received: ReceivedFrameworks) -> TypedValue:
    """A step that gives a network keeps the framework of the networks it reads."""
    output_type = get_return_type(call.function)
    if not holds_network_or_network_ref(output_type):
        return TypedValue(output_type)
    framework = _find_one_framework(call.step_id, received)
    if framework is None and holds_network(output_type):
        raise UndeclaredFrameworkError(
            f"the step {call.step_id!r} reads its network from a network variable; add one with "
            "add_network_variable"
        )
    return TypedValue(output_type, framework)


def _find_one_framework(step_id: str, received: ReceivedFrameworks) -> str | None:
    frameworks = [framework for _, framework in received]
    for framework in frameworks[1:]:
        if is_other_framework(framework, frameworks[0]):
            raise _build_step_framework_mismatch(step_id, (frameworks[0], framework))
    return next(iter(frameworks), None)


def _build_step_framework_mismatch(
    step_id: str, frameworks: tuple[str, str]
) -> FrameworkMismatchError:
    first, second = sorted(frameworks)
    return FrameworkMismatchError(
        f"the step {step_id!r} reads networks of the frameworks {first!r} and {second!r}, so "
        "the network that it gives has no one framework"
    )


def _validate_branch_frameworks(step_id: str, then: TypedValue, otherwise: TypedValue) -> None:
    if is_other_framework(then.framework, otherwise.framework):
        raise FrameworkMismatchError(
            f"the condition {step_id!r} gives {_build_network_text(then)} from then and "
            f"{_build_network_text(otherwise)} from otherwise, and both branches must give one "
            "framework"
        )


def _build_network_text(value: TypedValue) -> str:
    if value.framework is None:
        return "a network of no declared framework"
    return f"a {value.framework} network"


def _validate_change_reference(scope: Scope, change: AttributeChange, place: str) -> None:
    if isinstance(change.value, Reference):
        source = scope.get_reference_type(change.value, place)
        _validate_reference_type(source, change.operand_type, f"{place} reads in a change")


def _validate_reference_type(source: object, target: object, place: str) -> None:
    if not is_assignable(source, target):
        raise TypeMismatchError(
            f"{place} {build_type_text(source)}, which is not {build_type_text(target)}"
        )


def _find_branch_input(scope: Scope, step: ConditionStep) -> TypedValue:
    if step.branch_input is None:
        return TypedValue(None)
    return scope.get_reference_value(step.branch_input, f"the condition {step.step_id!r}")


def _get_item(scope: Scope, loop: ForEachStep) -> TypedValue:
    place = f"the loop {loop.step_id!r}"
    items = scope.get_reference_value(loop.items, f"the items of {place}")
    item_type = _find_item_type(items.value_type)
    if item_type is None:
        raise TypeMismatchError(
            f"{place} reads {build_type_text(items.value_type)} as its items, which is not "
            "tuple[T, ...] of one class T that is not a collection, such as tuple[int, ...]"
        )
    validate_writable_type(item_type, place)
    return TypedValue(item_type, items.framework)


def _find_item_type(items_type: object) -> type | None:
    arguments = get_args(items_type)
    if get_origin(items_type) is not tuple or len(arguments) != 2 or arguments[1] is not Ellipsis:
        return None
    item_type = arguments[0]
    return item_type if isinstance(item_type, type) else None


def _validate_max_passes(scope: Scope, step: LoopStep) -> None:
    if isinstance(step.max_passes, Reference):
        place = f"the max_passes of the loop {step.step_id!r}"
        source = scope.get_reference_type(step.max_passes, place)
        _validate_reference_type(source, int, f"{place} reads")


def _validate_loop_value(source: object, loop_type: object, place: str) -> None:
    if not is_assignable(source, loop_type):
        raise TypeMismatchError(
            f"{place} {build_type_text(source)}, which is not {build_type_text(loop_type)}, "
            "the type that the loop passes from pass to pass"
        )
