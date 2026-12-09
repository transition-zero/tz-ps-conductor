from __future__ import annotations

from collections.abc import Iterator
from typing import Final

from tz_ps_workflow._comparisons import Absolute
from tz_ps_workflow._condition_types import build_pass_read_text
from tz_ps_workflow._conditions import iterate_condition_parts, list_previous_reads
from tz_ps_workflow._graph import (
    BodyStep,
    BranchesStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_body_steps,
    iterate_steps,
)
from tz_ps_workflow._imports import iterate_imported_names
from tz_ps_workflow._names import (
    ABS_NAME,
    BRANCH_START_NAME,
    CURRENT_PASS_NAME,
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
    build_branch_name,
    build_output_name,
    build_pass_name,
    build_previous_name,
    build_python_name,
)
from tz_ps_workflow.errors import ReservedNameError

# The function that each kind of loop calls, and its own keywords, beside which each variable
# that a body reads is passed.
_LOOP_CALLS: Final[dict[type, tuple[str, frozenset[str]]]] = {
    LoopStep: ("loop_until", frozenset({"start", "max_passes", "on_limit", "id"})),
    ForEachStep: ("for_each", frozenset({"start", "items", "id"})),
    BranchesStep: ("run_branches", frozenset({"start", "over", "max_parallel", "id"})),
}


def validate_module_names(graph: WorkflowGraph) -> None:
    """Every step reserves the name of its output, whether or not a later step reads it."""
    owners: dict[str, str] = {}
    for name, owner in _iterate_module_names(graph):
        held = owners.setdefault(name, owner)
        if held != owner:
            raise ReservedNameError(
                f"{owner} would take the name {name!r} in the generated module, which {held} holds"
            )
    for body in iterate_body_steps(graph.steps):
        _validate_loop_keywords(graph, body)


def _iterate_module_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for module, name in iterate_imported_names(graph):
        yield name, f"{name!r} imported from {module!r}"
    yield build_python_name(graph.name), f"the workflow {graph.name!r}"
    for variable in graph.variables:
        yield variable.name, f"the variable {variable.name!r}"
    for step in iterate_steps(graph.steps):
        yield from _iterate_step_names(step)
    if any(isinstance(part, Absolute) for part in _iterate_condition_parts(graph)):
        yield ABS_NAME, "the built-in abs, which a condition calls"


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
    elif isinstance(step, BranchesStep):
        yield from _iterate_branch_names(step)


def _iterate_branch_names(step: BranchesStep) -> Iterator[tuple[str, str]]:
    yield build_branch_name(step.step_id), f"the body of the branches step {step.step_id!r}"
    yield BRANCH_START_NAME, "the network that every branch starts from"
    for name in step.over:
        # Each body is a function of its own, so two branches steps may share a value name.
        yield name, f"the branch value {name!r} of a branches step"


def _iterate_loop_test_names(loop: LoopStep) -> Iterator[tuple[str, str]]:
    for check in loop.finish_checks:
        for read in list_previous_reads(check.condition):
            name = build_previous_name(read.reference.step_id, read.reference.attributes)
            yield name, f"{build_pass_read_text(read)} in the test of the loop {loop.step_id!r}"


def _iterate_condition_parts(graph: WorkflowGraph) -> Iterator[object]:
    for step in iterate_steps(graph.steps):
        if isinstance(step, ConditionStep):
            yield from iterate_condition_parts(step.condition)
        elif isinstance(step, LoopStep):
            for check in step.finish_checks:
                yield from iterate_condition_parts(check.condition)


def _validate_loop_keywords(graph: WorkflowGraph, loop: BodyStep) -> None:
    called, keywords = _LOOP_CALLS[type(loop)]
    for variable in graph.list_loop_variables(loop):
        if variable.name in keywords:
            raise ReservedNameError(
                f"the body of the loop {loop.step_id!r} reads the variable {variable.name!r}, "
                f"which goes to {called} beside its own keyword {variable.name!r}"
            )
