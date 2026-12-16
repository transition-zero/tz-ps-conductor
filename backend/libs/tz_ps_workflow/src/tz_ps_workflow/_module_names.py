from __future__ import annotations

from collections.abc import Iterator
from typing import Final, NamedTuple

from tz_ps_workflow._comparisons import Absolute
from tz_ps_workflow._condition_types import build_pass_read_text
from tz_ps_workflow._conditions import iterate_condition_parts, list_previous_reads
from tz_ps_workflow._graph import (
    ConditionStep,
    ForEachStep,
    Loop,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
    iterate_graph_steps,
    iterate_loops,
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


_BODY_NAMES: Final = (LOOP_INPUT_NAME, LOOP_ITEM_NAME, CURRENT_PASS_NAME)


class _Claim(NamedTuple):
    name: str
    owner: str
    step_id: str | None


def validate_module_names(graph: WorkflowGraph, previous: WorkflowGraph | None = None) -> None:
    """Every step reserves the name of its output, whether or not a later step reads it.

    A clash is placed on the claim that ``previous`` did not hold."""
    held_before = (
        set()
        if previous is None
        else {(claim.name, claim.owner) for claim in _iterate_claims(previous)}
    )
    owners: dict[str, _Claim] = {}
    own_owner = f"the workflow {graph.name!r}"
    for claim in _iterate_claims(graph):
        held = owners.setdefault(claim.name, claim)
        if held.owner != claim.owner:
            raise _build_clash(held, claim, own_owner, held_before)
    for loop in iterate_loops(graph.steps):
        with locate_refusal(loop.step_id):
            _validate_loop_keywords(graph, loop)
    for function in graph.functions:
        for loop in iterate_loops(function.steps):
            with locate_refusal(loop.step_id):
                _validate_loop_keywords(function.build_graph(), loop)
    _validate_parameter_names(graph)


def list_names_of_parts(graph: WorkflowGraph) -> set[str]:
    """The names that the workflow, its functions and its steps take in the generated module.
    For a graph that need not be valid yet, so it leaves out the imports of a loop's types,
    which only a valid graph has."""
    steps = list(iterate_graph_steps(graph))
    return {
        *(name for name, _ in _iterate_workflow_names(graph)),
        *(name for step in steps for name, _ in _iterate_step_names(step)),
        *(step.function.__name__ for step in steps if isinstance(step, StepCall)),
    }


def _build_clash(
    held: _Claim, claim: _Claim, own_owner: str, held_before: set[tuple[str, str]]
) -> ReservedNameError:
    message = (
        f"{claim.owner} would take the name {claim.name!r} in the generated module, "
        f"which {held.owner} holds"
    )
    if own_owner in (held.owner, claim.owner):
        return WorkflowNameClashError(message)
    refusal = ReservedNameError(message)
    introduced = held if (claim.name, claim.owner) in held_before else claim
    refusal.step_id = introduced.step_id
    return refusal


def _iterate_claims(graph: WorkflowGraph) -> Iterator[_Claim]:
    for step_id, module, name in iterate_imported_names_by_step(graph):
        yield _Claim(name, f"{name!r} imported from {module!r}", step_id)
    for name, owner in _iterate_workflow_names(graph):
        yield _Claim(name, owner, None)
    for step in iterate_graph_steps(graph):
        for name, owner in _iterate_step_names(step):
            yield _Claim(name, owner, step.step_id)
    abs_step_id = _find_abs_step_id(graph)
    if abs_step_id is not None:
        yield _Claim(ABS_NAME, "the built-in abs, which a condition calls", abs_step_id)


def _find_abs_step_id(graph: WorkflowGraph) -> str | None:
    for step in iterate_graph_steps(graph):
        if any(isinstance(part, Absolute) for part in _iterate_step_condition_parts(step)):
            return step.step_id
    return None


def _iterate_workflow_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    yield build_python_name(graph.name), f"the workflow {graph.name!r}"
    for variable in graph.variables:
        yield variable.name, f"the variable {variable.name!r}"
    for function in graph.functions:
        yield build_python_name(function.name), f"the function {function.name!r}"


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


def _validate_parameter_names(graph: WorkflowGraph) -> None:
    """A parameter is a name inside its function, so it would hide a module name that the
    function's code reads, and a first parameter named ``loop_input`` reads as a pass."""
    if not graph.functions:
        return
    variables = {variable.name for variable in graph.variables}
    taken = {
        claim.name: claim.owner
        for claim in _iterate_claims(graph)
        if claim.name not in variables or claim.step_id is not None
    }
    for name in _BODY_NAMES:
        taken.setdefault(name, "a name the body of a loop takes")
    for function in graph.functions:
        for parameter in function.parameters:
            owner = taken.get(parameter.name)
            if owner is not None:
                raise ReservedNameError(
                    f"the parameter {parameter.name!r} of the function {function.name!r} would "
                    f"take a name in the generated module that {owner} holds"
                )


def _validate_loop_keywords(graph: WorkflowGraph, loop: Loop) -> None:
    called, keywords = _LOOP_CALLS[type(loop)]
    for variable in graph.list_loop_variables(loop):
        if variable.name in keywords:
            raise ReservedNameError(
                f"the body of the loop {loop.step_id!r} reads the variable {variable.name!r}, "
                f"which goes to {called} beside its own keyword {variable.name!r}"
            )
