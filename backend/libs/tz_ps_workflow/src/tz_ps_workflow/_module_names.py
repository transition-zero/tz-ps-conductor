from __future__ import annotations

from collections.abc import Iterator, Mapping
from typing import Final

from tz_ps_workflow._graph import (
    ForEachStep,
    LoopKind,
    LoopStep,
    LoopUntilStep,
    WorkflowGraph,
    build_loop_kind,
    iterate_loops,
    iterate_steps,
)
from tz_ps_workflow._imports import iterate_imported_names
from tz_ps_workflow._names import (
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
    build_output_name,
    build_pass_name,
    build_python_name,
)
from tz_ps_workflow.errors import ReservedNameError

# The loop call's own keywords, beside which each variable that a body reads is passed.
_LOOP_KEYWORDS: Final[Mapping[LoopKind, frozenset[str]]] = {
    LoopKind.LOOP_UNTIL: frozenset({"start", "max_passes", "on_limit", "id"}),
    LoopKind.FOR_EACH: frozenset({"start", "items", "id"}),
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
    for loop in iterate_loops(graph.steps):
        _validate_loop_keywords(graph, loop)


def _iterate_module_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for module, name in iterate_imported_names(graph):
        yield name, f"{name!r} imported from {module!r}"
    yield build_python_name(graph.name), f"the workflow {graph.name!r}"
    for variable in graph.variables:
        yield variable.name, f"the variable {variable.name!r}"
    for step in iterate_steps(graph.steps):
        yield build_output_name(step.step_id), f"the output of the step {step.step_id!r}"
        if isinstance(step, LoopUntilStep | ForEachStep):
            yield build_pass_name(step.step_id), f"the body of the loop {step.step_id!r}"
            yield LOOP_INPUT_NAME, "the input of a loop body"
        if isinstance(step, ForEachStep):
            yield LOOP_ITEM_NAME, "the item of a loop body"


def _validate_loop_keywords(graph: WorkflowGraph, loop: LoopStep) -> None:
    kind = build_loop_kind(loop)
    for variable in graph.list_loop_variables(loop):
        if variable.name in _LOOP_KEYWORDS[kind]:
            raise ReservedNameError(
                f"the body of the loop {loop.step_id!r} reads the variable {variable.name!r}, "
                f"which goes to {kind.value} beside its own keyword {variable.name!r}"
            )
