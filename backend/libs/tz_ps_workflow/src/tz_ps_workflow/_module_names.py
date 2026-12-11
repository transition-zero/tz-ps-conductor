from __future__ import annotations

from collections.abc import Iterable, Iterator
from typing import Final

from tz_ps_workflow._comparisons import Absolute
from tz_ps_workflow._condition_types import build_pass_read_text
from tz_ps_workflow._conditions import iterate_condition_parts, list_previous_reads
from tz_ps_workflow._graph import (
    ConditionStep,
    ForEachStep,
    Loop,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_loops,
    iterate_steps,
)
from tz_ps_workflow._imports import iterate_imported_names_by_step
from tz_ps_workflow._names import (
    ABS_NAME,
    CURRENT_PASS_NAME,
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
    build_output_name,
    build_pass_name,
    build_previous_name,
    build_python_name,
)
from tz_ps_workflow.errors import ReservedNameError, WorkflowNameClashError, locate_refusal

# The function that each kind of loop calls, and its own keywords, beside which each variable
# that a body reads is passed.
_LOOP_CALLS: Final[dict[type, tuple[str, frozenset[str]]]] = {
    LoopStep: ("loop_until", frozenset({"start", "max_passes", "on_limit", "id"})),
    ForEachStep: ("for_each", frozenset({"start", "items", "id"})),
}


def validate_module_names(graph: WorkflowGraph) -> None:
    """Every step reserves the name of its output, whether or not a later step reads it."""
    owners: dict[str, tuple[str, str | None]] = {}
    workflow_name = build_python_name(graph.name)
    for step_id, module, name in iterate_imported_names_by_step(graph):
        _add_names(owners, [(name, f"{name!r} imported from {module!r}")], workflow_name, step_id)
    _add_names(owners, _iterate_workflow_names(graph), workflow_name)
    for step in iterate_steps(graph.steps):
        _add_names(owners, _iterate_step_names(step), workflow_name, step.step_id)
    abs_step_id = _find_abs_step_id(graph)
    if abs_step_id is not None:
        _add_names(
            owners,
            [(ABS_NAME, "the built-in abs, which a condition calls")],
            workflow_name,
            abs_step_id,
        )
    for loop in iterate_loops(graph.steps):
        with locate_refusal(loop.step_id):
            _validate_loop_keywords(graph, loop)


def _add_names(
    owners: dict[str, tuple[str, str | None]],
    names: Iterable[tuple[str, str]],
    workflow_name: str,
    step_id: str | None = None,
) -> None:
    for name, owner in names:
        held, held_step_id = owners.setdefault(name, (owner, step_id))
        if held != owner:
            message = (
                f"{owner} would take the name {name!r} in the generated module, which {held} holds"
            )
            if name == workflow_name:
                raise WorkflowNameClashError(message)
            refusal = ReservedNameError(message)
            refusal.step_id = step_id or held_step_id
            raise refusal


def _find_abs_step_id(graph: WorkflowGraph) -> str | None:
    for step in iterate_steps(graph.steps):
        if any(isinstance(part, Absolute) for part in _iterate_step_condition_parts(step)):
            return step.step_id
    return None


def _iterate_workflow_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    yield build_python_name(graph.name), f"the workflow {graph.name!r}"
    for variable in graph.variables:
        yield variable.name, f"the variable {variable.name!r}"


def _iterate_step_names(step: Step) -> Iterator[tuple[str, str]]:
    yield build_output_name(step.step_id), f"the output of the step {step.step_id!r}"
    if isinstance(step, LoopStep | ForEachStep):
        yield build_pass_name(step.step_id), f"the body of the loop {step.step_id!r}"
        yield LOOP_INPUT_NAME, "the input of a loop body"
    if isinstance(step, LoopStep):
        yield CURRENT_PASS_NAME, "the pass of a loop body"
        yield from _iterate_loop_test_names(step)
    elif isinstance(step, ForEachStep):
        yield LOOP_ITEM_NAME, "the item of a pass of a loop over a list"


def _iterate_loop_test_names(loop: LoopStep) -> Iterator[tuple[str, str]]:
    for check in loop.finish_checks:
        for read in list_previous_reads(check.condition):
            name = build_previous_name(read.reference.step_id, read.reference.attributes)
            yield name, f"{build_pass_read_text(read)} in the test of the loop {loop.step_id!r}"


def _iterate_step_condition_parts(step: Step) -> Iterator[object]:
    if isinstance(step, ConditionStep):
        yield from iterate_condition_parts(step.condition)
    elif isinstance(step, LoopStep):
        for check in step.finish_checks:
            yield from iterate_condition_parts(check.condition)


def _validate_loop_keywords(graph: WorkflowGraph, loop: Loop) -> None:
    called, keywords = _LOOP_CALLS[type(loop)]
    for variable in graph.list_loop_variables(loop):
        if variable.name in keywords:
            raise ReservedNameError(
                f"the body of the loop {loop.step_id!r} reads the variable {variable.name!r}, "
                f"which goes to {called} beside its own keyword {variable.name!r}"
            )
