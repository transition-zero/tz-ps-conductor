from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._condition_types import validate_condition_types
from tz_ps_workflow._graph import (
    ConditionStep,
    FinishCheck,
    ForEachStep,
    LoopUntilStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._loop_items import build_item_type
from tz_ps_workflow._loops import LoopResult, OnLimit
from tz_ps_workflow._references import Reference
from tz_ps_workflow._scopes import Scope
from tz_ps_workflow._type_code import validate_writable_type
from tz_ps_workflow._types import build_type_text, get_return_type, is_assignable
from tz_ps_workflow._values import validate_value_type
from tz_ps_workflow.errors import TypeMismatchError


def validate_graph(graph: WorkflowGraph) -> None:
    _GraphCheck(graph).validate()


@dataclass(frozen=True)
class LoopShapes:
    """The type that each loop passes from pass to pass, and the item type of each loop over a
    list, both by loop id."""

    loop_types: Mapping[str, object]
    item_types: Mapping[str, object]


def build_loop_shapes(graph: WorkflowGraph) -> LoopShapes:
    check = _GraphCheck(graph)
    check.validate()
    return LoopShapes(check.loop_types, check.item_types)


class _GraphCheck:
    def __init__(self, graph: WorkflowGraph) -> None:
        self._graph = graph
        self.loop_types: dict[str, object] = {}
        self.item_types: dict[str, object] = {}

    def validate(self) -> None:
        self._validate_block(Scope(self._graph), self._graph.steps, None)

    def _validate_block(self, scope: Scope, steps: Sequence[Step], input_type: object) -> object:
        """The type that the block gives: its last step's, or ``input_type`` when it is empty."""
        for step in steps:
            input_type = self._validate_step(scope, step)
            scope = scope.build_with_output(step.step_id, input_type)
        return input_type

    def _validate_step(self, scope: Scope, step: Step) -> object:
        if isinstance(step, StepCall):
            _validate_reference_arguments(scope, step)
            return get_return_type(step.function)
        if isinstance(step, LoopUntilStep):
            return self._validate_loop_step(scope, step)
        if isinstance(step, ForEachStep):
            return self._validate_for_each_step(scope, step)
        return self._validate_condition_step(scope, step)

    def _validate_condition_step(self, scope: Scope, step: ConditionStep) -> object:
        validate_condition_types(scope, step.condition, f"the condition of {step.step_id!r}")
        input_type = _find_branch_input_type(scope, step)
        then = self._validate_block(scope, step.then, input_type)
        otherwise = self._validate_block(scope, step.otherwise, input_type)
        if then != otherwise:
            raise TypeMismatchError(
                f"the condition {step.step_id!r} gives {build_type_text(then)} from then and "
                f"{build_type_text(otherwise)} from otherwise, and both branches must give one "
                "type"
            )
        return then

    def _validate_loop_step(self, scope: Scope, step: LoopUntilStep) -> object:
        place = f"the loop {step.step_id!r}"
        loop_type = scope.get_reference_type(step.start, place)
        validate_writable_type(loop_type, place)
        _validate_max_passes(scope, step)
        self.loop_types[step.step_id] = loop_type
        last_type = self._validate_body(scope.build_body_scope(loop_type), step, loop_type)
        _validate_loop_value(last_type, loop_type, f"the last step of {place} gives")
        if step.on_limit is OnLimit.STOP:
            return loop_type
        return LoopResult[loop_type]  # type: ignore[valid-type]

    def _validate_for_each_step(self, scope: Scope, step: ForEachStep) -> object:
        place = f"the loop {step.step_id!r}"
        loop_type = scope.get_reference_type(step.start, place)
        validate_writable_type(loop_type, place)
        items_place = f"the items of {place}"
        item_type = build_item_type(scope.get_reference_type(step.items, items_place), items_place)
        self.loop_types[step.step_id] = loop_type
        self.item_types[step.step_id] = item_type
        body_scope = scope.build_body_scope(loop_type, item_type)
        last_type = self._validate_block(body_scope, step.body, loop_type)
        _validate_loop_value(last_type, loop_type, f"the last step of {place} gives")
        return loop_type

    def _validate_body(self, scope: Scope, loop: LoopUntilStep, loop_type: object) -> object:
        """The type of the next pass's input: the last step's, or the loop's own."""
        last_type = loop_type
        for item in loop.body:
            if isinstance(item, FinishCheck):
                _validate_finish_check(scope, item, loop.step_id, loop_type)
            else:
                last_type = self._validate_step(scope, item)
                scope = scope.build_with_output(item.step_id, last_type)
        return last_type


def _validate_reference_arguments(scope: Scope, call: StepCall) -> None:
    for argument in iterate_bound_arguments(call):
        place = call.build_argument_place(argument.name)
        if isinstance(argument.value, Reference):
            source = scope.get_reference_type(argument.value, place)
            _validate_reference_type(source, argument.annotation, f"{place} reads")
        elif isinstance(argument.value, AttributeChange):
            _validate_change_reference(scope, argument.value, place)


def _validate_change_reference(scope: Scope, change: AttributeChange, place: str) -> None:
    if isinstance(change.value, Reference):
        source = scope.get_reference_type(change.value, place)
        _validate_reference_type(source, change.operand_type, f"{place} reads in a change")


def _validate_reference_type(source: object, target: object, place: str) -> None:
    if not is_assignable(source, target):
        raise TypeMismatchError(
            f"{place} {build_type_text(source)}, which is not {build_type_text(target)}"
        )


def _find_branch_input_type(scope: Scope, step: ConditionStep) -> object:
    if step.branch_input is None:
        return None
    return scope.get_reference_type(step.branch_input, f"the condition {step.step_id!r}")


def _validate_max_passes(scope: Scope, step: LoopUntilStep) -> None:
    if isinstance(step.max_passes, Reference):
        place = f"the max_passes of the loop {step.step_id!r}"
        source = scope.get_reference_type(step.max_passes, place)
        _validate_reference_type(source, int, f"{place} reads")


def _validate_finish_check(
    scope: Scope, check: FinishCheck, loop_id: str, loop_type: object
) -> None:
    validate_condition_types(scope, check.condition, f"the stop condition of the loop {loop_id!r}")
    place = f"the stop value of the loop {loop_id!r}"
    if isinstance(check.value, Reference):
        source = scope.get_reference_type(check.value, place)
        _validate_loop_value(source, loop_type, f"{place} reads")
    else:
        validate_value_type(check.value, loop_type, place)


def _validate_loop_value(source: object, loop_type: object, place: str) -> None:
    if not is_assignable(source, loop_type):
        raise TypeMismatchError(
            f"{place} {build_type_text(source)}, which is not {build_type_text(loop_type)}, "
            "the type that the loop passes from pass to pass"
        )
