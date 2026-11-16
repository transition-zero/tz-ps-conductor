from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TypeAlias, get_args, get_origin

from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._branch_results import BranchResults
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._condition_types import ConditionScope, validate_condition_types
from tz_ps_workflow._expressions import validate_call_expressions
from tz_ps_workflow._frameworks import (
    holds_network,
    holds_network_or_network_ref,
    is_other_framework,
)
from tz_ps_workflow._graph import (
    BranchesStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    Loop,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._loops import LoopResult, OnLimit
from tz_ps_workflow._references import Reference
from tz_ps_workflow._scopes import Scope, TypedValue
from tz_ps_workflow._step_definition import is_recorded_step
from tz_ps_workflow._type_code import validate_writable_type
from tz_ps_workflow._types import build_type_text, get_return_type, is_assignable
from tz_ps_workflow._values import validate_value_type
from tz_ps_workflow.errors import (
    FrameworkMismatchError,
    TypeMismatchError,
    UndeclaredFrameworkError,
    set_refusal_place,
)

ReceivedFrameworks: TypeAlias = tuple[tuple[str, str], ...]


def validate_graph(graph: WorkflowGraph) -> None:
    _GraphCheck(graph).validate()


@dataclass(frozen=True)
class LoopTypes:
    """By the id of each loop, the type that it passes from pass to pass, the type that it
    gives, and for a loop over a list, the type of one item. For a branches step, ``passed``
    holds the type that one branch records, ``outputs`` the ``BranchResults`` that the step
    gives, ``starts`` the type that every branch starts from, and ``branch_values`` the type of
    each of its branch values by name."""

    passed: Mapping[str, object]
    outputs: Mapping[str, object]
    items: Mapping[str, object]
    branch_values: Mapping[str, Mapping[str, object]]
    starts: Mapping[str, object]


def build_loop_types(graph: WorkflowGraph) -> LoopTypes:
    check = _GraphCheck(graph)
    check.validate()
    return LoopTypes(
        check.loop_types,
        check.loop_outputs,
        check.item_types,
        check.branch_value_types,
        check.branch_starts,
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
        self.branch_value_types: dict[str, dict[str, object]] = {}
        self.branch_starts: dict[str, object] = {}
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
        if isinstance(step, ForEachStep):
            return self._validate_for_each_step(scope, step)
        if isinstance(step, BranchesStep):
            return self._validate_branches_step(scope, step)
        return self._validate_condition_step(scope, step)

    def _validate_step_call(self, scope: Scope, call: StepCall) -> TypedValue:
        with set_refusal_place(call.step_id):
            _validate_reference_arguments(scope, call)
            received = _list_received_frameworks(scope, call)
            validate_call_expressions(call, dict(received))
            # The output's framework is the call's, so its refusal belongs to the call.
            output = _build_call_output(call, received)
        self.received_frameworks[call.step_id] = received
        return output

    def _validate_condition_step(self, scope: Scope, step: ConditionStep) -> TypedValue:
        with set_refusal_place(step.step_id):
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
        with set_refusal_place(step.step_id):
            return self._validate_loop_parts(scope, step)

    def _validate_loop_parts(self, scope: Scope, step: LoopStep) -> TypedValue:
        start = _validate_loop_start(scope, step)
        with set_refusal_place(step.step_id, "max_passes"):
            _validate_max_passes(scope, step)
        self.loop_types[step.step_id] = start.value_type
        loop_check = _LoopCheck(step.step_id, start, _list_recorded_step_ids(step))
        last = self._validate_body(scope.build_body_scope(start, None), step, loop_check)
        loop_check.validate_last(last)
        output = _build_loop_output(step, start)
        self.loop_outputs[step.step_id] = output.value_type
        return output

    def _validate_for_each_step(self, scope: Scope, step: ForEachStep) -> TypedValue:
        """A pass gives the output of its last step, and the loop gives the last pass's."""
        start = _validate_loop_start(scope, step)
        item = _get_item(scope, step)
        self.loop_types[step.step_id] = start.value_type
        self.loop_outputs[step.step_id] = start.value_type
        self.item_types[step.step_id] = item.value_type
        last = self._validate_block(scope.build_body_scope(start, item), step.steps, start)
        _LoopCheck(step.step_id, start, frozenset()).validate_last(last)
        return start

    def _validate_branches_step(self, scope: Scope, step: BranchesStep) -> TypedValue:
        """Every branch runs the same body from the same start, so the body is checked once.
        The branches step's own output is read in #2024, so it gives nothing here yet."""
        start = _validate_branches_start(scope, step)
        _validate_max_parallel_reference(scope, step)
        values = _build_branch_value_types(step)
        self.branch_value_types[step.step_id] = {
            name: given.value_type for name, given in values.items()
        }
        self.branch_starts[step.step_id] = start.value_type
        last = self._validate_block(scope.build_branch_scope(start, values), step.steps, start)
        # A branch's row records the body's own output, so that is what `passed` holds.
        self.loop_types[step.step_id] = last.value_type
        given = _build_branch_results_type(last.value_type)
        self.loop_outputs[step.step_id] = given
        return TypedValue(given, last.framework)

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


def _build_branch_results_type(output_type: object) -> object:
    """``BranchResults[T]`` where ``T`` is what one branch gives, built at run time because the
    type comes from the graph."""
    return BranchResults[output_type]  # type: ignore[valid-type]


def _validate_branches_start(scope: Scope, step: BranchesStep) -> TypedValue:
    place = f"the branches step {step.step_id!r}"
    start = scope.get_reference_value(step.start, place)
    validate_writable_type(start.value_type, place)
    return start


def _validate_max_parallel_reference(scope: Scope, step: BranchesStep) -> None:
    if not isinstance(step.max_parallel, Reference):
        return
    place = f"the max_parallel of the branches step {step.step_id!r}"
    given = scope.get_reference_type(step.max_parallel, place)
    if not is_assignable(given, int):
        raise TypeMismatchError(
            f"{place} reads {build_type_text(given)}, and a limit of branches is an int"
        )


def _build_branch_value_types(step: BranchesStep) -> dict[str, TypedValue]:
    """A branch value holds one type for every branch, which the builder's plain value check
    already narrowed to a scalar."""
    return {
        name: TypedValue(_build_one_value_type(name, values, step.step_id))
        for name, values in step.over.items()
    }


def _build_one_value_type(name: str, values: tuple[object, ...], step_id: str) -> object:
    types = {type(value) for value in values}
    if len(types) > 1:
        spelled = ", ".join(sorted(held.__name__ for held in types))
        raise TypeMismatchError(
            f"the branch value {name!r} of the branches step {step_id!r} holds values of more "
            f"than one type ({spelled}); every branch reads it as one type"
        )
    return next(iter(types))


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
        with set_refusal_place(call.step_id, argument.name):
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
