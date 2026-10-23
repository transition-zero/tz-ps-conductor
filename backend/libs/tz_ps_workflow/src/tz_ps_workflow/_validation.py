from __future__ import annotations

from collections.abc import Sequence

from tz_ps_workflow._arguments import iterate_bound_arguments
from tz_ps_workflow._condition_types import validate_condition_types
from tz_ps_workflow._graph import ConditionStep, Step, StepCall, WorkflowGraph
from tz_ps_workflow._references import Reference
from tz_ps_workflow._scopes import Scope
from tz_ps_workflow._types import build_type_text, get_return_type, is_assignable
from tz_ps_workflow.errors import TypeMismatchError


def validate_graph(graph: WorkflowGraph) -> None:
    """Checks each reference against what its place in the workflow can read."""
    _validate_block(Scope(graph), graph.steps, None)


def _validate_block(scope: Scope, steps: Sequence[Step], input_type: object) -> object:
    """The type that the block gives: its last step's, or ``input_type`` when it is empty."""
    for step in steps:
        input_type = _validate_step(scope, step)
        scope = scope.build_with_output(step.step_id, input_type)
    return input_type


def _validate_step(scope: Scope, step: Step) -> object:
    if isinstance(step, StepCall):
        _validate_reference_arguments(scope, step)
        return get_return_type(step.function)
    return _validate_condition_step(scope, step)


def _validate_reference_arguments(scope: Scope, call: StepCall) -> None:
    for argument in iterate_bound_arguments(call):
        if isinstance(argument.value, Reference):
            place = argument.build_place(call)
            source = scope.get_reference_type(argument.value, place)
            _validate_reference_type(source, argument.annotation, place)


def _validate_reference_type(source: object, target: object, place: str) -> None:
    if not is_assignable(source, target):
        raise TypeMismatchError(
            f"{place} reads {build_type_text(source)}, which is not {build_type_text(target)}"
        )


def _validate_condition_step(scope: Scope, step: ConditionStep) -> object:
    validate_condition_types(scope, step.condition, f"the condition of {step.step_id!r}")
    input_type = _find_branch_input_type(scope, step)
    then = _validate_block(scope, step.then, input_type)
    otherwise = _validate_block(scope, step.otherwise, input_type)
    if then != otherwise:
        raise TypeMismatchError(
            f"the condition {step.step_id!r} gives {build_type_text(then)} from then and "
            f"{build_type_text(otherwise)} from otherwise, and both branches must give one type"
        )
    return then


def _find_branch_input_type(scope: Scope, step: ConditionStep) -> object:
    if step.branch_input is None:
        return None
    return scope.get_reference_type(step.branch_input, f"the condition {step.step_id!r}")
