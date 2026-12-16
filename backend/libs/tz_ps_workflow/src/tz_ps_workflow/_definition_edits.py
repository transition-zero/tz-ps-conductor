"""Change the variables and the functions of an open graph, and each read and call of them."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

from tz_ps_workflow._edit_operations import RemoveFunction, SetVariables, UpdateFunction
from tz_ps_workflow._functions import find_call_input_parameter, validate_new_function_name
from tz_ps_workflow._graph import (
    CallStep,
    FunctionDefinition,
    Variable,
    WorkflowGraph,
    iterate_graph_steps,
)
from tz_ps_workflow._graph_blocks import build_graph_with_step, get_function_named
from tz_ps_workflow._name_history import NameHistory
from tz_ps_workflow._open_graph import BY_POSITION, build_bound_graph, is_by_position
from tz_ps_workflow._read_remedies import build_reader_remedy
from tz_ps_workflow._read_sources import build_sources
from tz_ps_workflow._rebuilt_workflow import build_checked_parameters, build_checked_variables
from tz_ps_workflow._reference_names import Names, build_renamed_graph
from tz_ps_workflow._references import Var
from tz_ps_workflow._source_text import build_owner_text, build_slot_text
from tz_ps_workflow.errors import (
    FunctionStillCalledError,
    RemovedVariableReadError,
    RenameSourceError,
)


@dataclass(frozen=True)
class DefinitionChange:
    """``names`` leads from the names of the graph before to those of ``graph``."""

    graph: WorkflowGraph
    names: Names


def build_variables_change(
    graph: WorkflowGraph, operation: SetVariables, history: NameHistory
) -> DefinitionChange:
    ordered = sorted(operation.variables, key=lambda variable: variable.has_default)
    variables = build_checked_variables(graph.name, ordered)
    renames = _build_renames(
        graph.variables,
        variables,
        operation.renamed_from,
        _Owner("variable", f"the workflow {graph.name!r}"),
    )
    _validate_no_reader_of_a_reused_name(graph, renames, history, None)
    names = Names(variables=renames)
    return DefinitionChange(replace(build_renamed_graph(graph, names), variables=variables), names)


def build_function_change(
    graph: WorkflowGraph, operation: UpdateFunction, history: NameHistory
) -> DefinitionChange:
    function = get_function_named(graph, operation.name)
    name = function.name if operation.new_name is None else operation.new_name
    if name != function.name:
        validate_new_function_name(graph, name)
    renames: Mapping[str, str | None] = {}
    parameters = None
    if operation.parameters is not None:
        parameters = build_checked_parameters(function, operation.parameters)
        owner = _Owner("parameter", f"the function {function.name!r}")
        renames = _build_renames(function.parameters, parameters, operation.renamed_from, owner)
        _validate_no_reader_of_a_reused_name(graph, renames, history, function.name)
    names = Names(functions={function.name: name}, parameters={function.name: renames})
    renamed = build_renamed_graph(graph, names)
    functions = tuple(
        replace(
            held,
            parameters=held.parameters if parameters is None else parameters,
            result=held.result if operation.result is None else operation.result,
        )
        if held.name == name
        else held
        for held in renamed.functions
    )
    changed = replace(renamed, functions=functions)
    return DefinitionChange(_build_graph_with_moved_inputs(changed, function, name, renames), names)


def _build_graph_with_moved_inputs(
    graph: WorkflowGraph, before: FunctionDefinition, name: str, renames: Mapping[str, str | None]
) -> WorkflowGraph:
    """Where the parameter that took each call's input is gone or is no longer first, the input
    goes with it or becomes its argument, so it never reaches the parameter now first."""
    taken = find_call_input_parameter(before)
    taken_now = find_call_input_parameter(get_function_named(graph, name))
    moved_to = None if taken is None else renames.get(taken.name, taken.name)
    if taken is None or (taken_now is not None and taken_now.name == moved_to):
        return graph
    for call in tuple(iterate_graph_steps(graph)):
        if (
            isinstance(call, CallStep)
            and call.function_name == name
            and not is_by_position(call.input)
        ):
            given = () if moved_to is None else ((moved_to, call.input),)
            moved = replace(call, input=BY_POSITION, arguments=(*call.arguments, *given))
            graph = build_graph_with_step(graph, call.step_id, moved)
    return graph


def build_function_removal(graph: WorkflowGraph, operation: RemoveFunction) -> DefinitionChange:
    function = get_function_named(graph, operation.name)
    for call in iterate_graph_steps(graph):
        if not isinstance(call, CallStep) or call.function_name != function.name:
            continue
        raise FunctionStillCalledError(
            f"the call {call.step_id!r} uses the function {function.name!r}, so this edit cannot "
            "remove it; remove each call of it, or update it to call another function, in an "
            "operation before this one"
        )
    left = tuple(held for held in graph.functions if held is not function)
    return DefinitionChange(replace(graph, functions=left), Names(functions={function.name: None}))


@dataclass(frozen=True)
class _Owner:
    """``kind`` is what ``text`` holds: a variable, or a parameter."""

    kind: str
    text: str


def _build_renames(
    before: Sequence[Variable],
    after: Sequence[Variable],
    renamed_from: Mapping[str, str],
    owner: _Owner,
) -> dict[str, str | None]:
    """The new name of each name of ``before``, or None where ``after`` holds it no more."""
    renames: dict[str, str | None] = {variable.name: None for variable in before}
    for variable in after:
        old_name = renamed_from.get(variable.name, variable.name)
        if old_name not in renames:
            if variable.name not in renamed_from:
                continue
            raise RenameSourceError(
                f"the {owner.kind} {variable.name!r} is renamed from {old_name!r}, and "
                f"{owner.text} has no {owner.kind} {old_name!r}"
            )
        taken_by = renames[old_name]
        if taken_by is not None:
            raise RenameSourceError(
                f"both {taken_by!r} and {variable.name!r} take the place of the {owner.kind} "
                f"{old_name!r}; rename it to one of them"
            )
        renames[old_name] = variable.name
    return renames


def _validate_no_reader_of_a_reused_name(
    graph: WorkflowGraph,
    renames: Mapping[str, str | None],
    history: NameHistory,
    function_name: str | None,
) -> None:
    """A read of a name that is gone would read what takes the name, with nothing to show it."""
    reused = {
        name: old_name
        for old_name, name in renames.items()
        if name not in (None, old_name)
        and (history.is_removed(name, function_name) or renames.get(name, name) is None)
    }
    if not reused:
        return
    kind = "variable" if function_name is None else "parameter"
    for slot, supplied in build_sources(build_bound_graph(graph)).items():
        for source in supplied:
            reference = source.reference
            if (
                not isinstance(reference, Var)
                or source.function_name != function_name
                or reference.name not in reused
            ):
                continue
            remedy = build_reader_remedy(graph, slot, "value")
            raise RemovedVariableReadError(
                f"{build_owner_text(slot)} reads {reference.name!r} as "
                f"{build_slot_text(slot.slot)}, and this edit gives that name to the {kind} that "
                f"was {reused[reference.name]!r}; {remedy} in an operation before "
                "this one"
            )
