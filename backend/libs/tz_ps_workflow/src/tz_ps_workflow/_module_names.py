from __future__ import annotations

from collections.abc import Iterator

from tz_ps_workflow._graph import WorkflowGraph, iterate_steps
from tz_ps_workflow._imports import iterate_imported_names
from tz_ps_workflow._names import build_output_name, build_python_name
from tz_ps_workflow.errors import ReservedNameError


def validate_module_names(graph: WorkflowGraph) -> None:
    """Every step reserves the name of its output, whether or not a later step reads it."""
    owners: dict[str, str] = {}
    for name, owner in _iterate_module_names(graph):
        held = owners.setdefault(name, owner)
        if held != owner:
            raise ReservedNameError(
                f"{owner} would take the name {name!r} in the generated module, which {held} holds"
            )


def _iterate_module_names(graph: WorkflowGraph) -> Iterator[tuple[str, str]]:
    for module, name in iterate_imported_names(graph):
        yield name, f"{name!r} imported from {module!r}"
    yield build_python_name(graph.name), f"the workflow {graph.name!r}"
    for variable in graph.variables:
        yield variable.name, f"the variable {variable.name!r}"
    for step in iterate_steps(graph.steps):
        yield build_output_name(step.step_id), f"the output of the step {step.step_id!r}"
