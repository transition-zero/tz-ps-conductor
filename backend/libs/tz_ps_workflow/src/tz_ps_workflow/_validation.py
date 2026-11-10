from __future__ import annotations

from collections.abc import Sequence
from typing import TypeAlias

from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._condition_types import validate_condition_types
from tz_ps_workflow._frameworks import (
    holds_network,
    holds_network_or_network_ref,
    is_other_framework,
)
from tz_ps_workflow._graph import (
    ConditionStep,
    FinishCheck,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._loops import LoopResult, OnLimit
from tz_ps_workflow._references import Reference
from tz_ps_workflow._scopes import Scope, TypedValue
from tz_ps_workflow._type_code import validate_writable_type
from tz_ps_workflow._types import build_type_text, get_return_type, is_assignable
from tz_ps_workflow._values import validate_value_type
from tz_ps_workflow.errors import (
    FrameworkMismatchError,
    TypeMismatchError,
    UndeclaredFrameworkError,
)

ReceivedFrameworks: TypeAlias = tuple[tuple[str, str], ...]


def validate_graph(graph: WorkflowGraph) -> None:
    _GraphCheck(graph).validate()


def build_loop_types(graph: WorkflowGraph) -> dict[str, object]:
    """The type that each loop, by id, passes from pass to pass."""
    check = _GraphCheck(graph)
    check.validate()
    return check.loop_types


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
        self.received_frameworks: dict[str, ReceivedFrameworks] = {}

    def validate(self) -> None:
        self._validate_block(Scope(self._graph), self._graph.steps, TypedValue(None))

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
        return self._validate_condition_step(scope, step)

    def _validate_step_call(self, scope: Scope, call: StepCall) -> TypedValue:
        _validate_reference_arguments(scope, call)
        received = _list_received_frameworks(scope, call)
        self.received_frameworks[call.step_id] = received
        return _build_call_output(call, received)

    def _validate_condition_step(self, scope: Scope, step: ConditionStep) -> TypedValue:
        validate_condition_types(scope, step.condition, f"the condition of {step.step_id!r}")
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
        place = f"the loop {step.step_id!r}"
        start = scope.get_reference_value(step.start, place)
        validate_writable_type(start.value_type, place)
        _validate_max_passes(scope, step)
        self.loop_types[step.step_id] = start.value_type
        last = self._validate_body(scope.build_body_scope(start), step, start)
        _validate_loop_value(last.value_type, start.value_type, f"the last step of {place} gives")
        _validate_loop_framework(step.step_id, last, start, "the last step of its body gives")
        return _build_loop_output(step, start)

    def _validate_body(self, scope: Scope, loop: LoopStep, start: TypedValue) -> TypedValue:
        """What the next pass reads: the last step's output, or the loop's own input."""
        last = start
        for item in loop.body:
            if isinstance(item, FinishCheck):
                _validate_finish_check(scope, item, loop.step_id, start)
            else:
                last = self._validate_step(scope, item)
                scope = scope.build_with_output(item.step_id, last)
        return last


def _build_loop_output(loop: LoopStep, start: TypedValue) -> TypedValue:
    if loop.on_limit is OnLimit.STOP:
        return start
    loop_type = start.value_type
    return TypedValue(LoopResult[loop_type], start.framework)  # type: ignore[valid-type]


def _validate_reference_arguments(scope: Scope, call: StepCall) -> None:
    for argument in iterate_bound_arguments(call):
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
    first = next(iter(frameworks), None)
    other = next(
        (framework for framework in frameworks if is_other_framework(framework, first)), None
    )
    if first is not None and other is not None:
        names = sorted((first, other))
        raise FrameworkMismatchError(
            f"the step {step_id!r} reads networks of the frameworks {names[0]!r} and "
            f"{names[1]!r}, so the network that it gives has no one framework"
        )
    return first


def _validate_branch_frameworks(step_id: str, then: TypedValue, otherwise: TypedValue) -> None:
    if is_other_framework(then.framework, otherwise.framework):
        raise FrameworkMismatchError(
            f"the condition {step_id!r} gives a {then.framework} network from then and a "
            f"{otherwise.framework} network from otherwise, and both branches must give one "
            "framework"
        )


def _validate_loop_framework(loop_id: str, given: TypedValue, start: TypedValue, part: str) -> None:
    if is_other_framework(given.framework, start.framework):
        raise FrameworkMismatchError(
            f"the loop {loop_id!r} starts with a {start.framework} network, and {part} a "
            f"{given.framework} network; a loop keeps the framework of its start"
        )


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


def _validate_max_passes(scope: Scope, step: LoopStep) -> None:
    if isinstance(step.max_passes, Reference):
        place = f"the max_passes of the loop {step.step_id!r}"
        source = scope.get_reference_type(step.max_passes, place)
        _validate_reference_type(source, int, f"{place} reads")


def _validate_finish_check(
    scope: Scope, check: FinishCheck, loop_id: str, start: TypedValue
) -> None:
    validate_condition_types(scope, check.condition, f"the stop condition of the loop {loop_id!r}")
    place = f"the stop value of the loop {loop_id!r}"
    if isinstance(check.value, Reference):
        given = scope.get_reference_value(check.value, place)
        _validate_loop_value(given.value_type, start.value_type, f"{place} reads")
        _validate_loop_framework(loop_id, given, start, "its stop value reads")
    else:
        validate_value_type(check.value, start.value_type, place)


def _validate_loop_value(source: object, loop_type: object, place: str) -> None:
    if not is_assignable(source, loop_type):
        raise TypeMismatchError(
            f"{place} {build_type_text(source)}, which is not {build_type_text(loop_type)}, "
            "the type that the loop passes from pass to pass"
        )
