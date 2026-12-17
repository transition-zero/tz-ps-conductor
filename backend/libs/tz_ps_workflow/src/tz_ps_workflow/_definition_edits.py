"""Change the variables and the functions of an open graph, and each read and call of them."""

from __future__ import annotations

from collections.abc import Mapping, Sequence, Set
from dataclasses import dataclass, field, replace
from typing import cast

from tz_ps_workflow._bridges import Bridges, find_flow
from tz_ps_workflow._edit_operations import RemoveFunction, SetVariables, UpdateFunction
from tz_ps_workflow._functions import find_call_input_parameter, validate_new_function_name
from tz_ps_workflow._graph import (
    CallStep,
    FunctionDefinition,
    Variable,
    WorkflowGraph,
    iterate_graph_steps,
)
from tz_ps_workflow._graph_blocks import (
    build_graph_with_step,
    get_function_named,
    get_step,
)
from tz_ps_workflow._name_history import NameHistory
from tz_ps_workflow._open_graph import BY_POSITION, build_bound_graph, is_by_position
from tz_ps_workflow._read_remedies import build_reader_remedy
from tz_ps_workflow._read_sources import build_sources
from tz_ps_workflow._reader_pins import is_read_by_position
from tz_ps_workflow._rebuilt_workflow import build_checked_parameters, build_checked_variables
from tz_ps_workflow._reference_names import Names, build_renamed_graph
from tz_ps_workflow._references import Reference, Var
from tz_ps_workflow._source_text import build_owner_text, build_slot_text
from tz_ps_workflow.errors import (
    FunctionStillCalledError,
    RemovedVariableReadError,
    RenameSourceError,
)


@dataclass(frozen=True)
class DroppedValue:
    """A plain value that the call ``step_id`` gave a parameter that an edit removed.
    ``parameter`` is the name from before the edit, where the parameter had one."""

    step_id: str
    parameter: str
    value: object


@dataclass(frozen=True)
class DefinitionChange:
    """``names`` leads from the names of the graph before to those of ``graph``."""

    graph: WorkflowGraph
    names: Names
    dropped: tuple[DroppedValue, ...] = ()
    moved_inputs: Mapping[str, tuple[str, Reference] | None] = field(default_factory=dict)
    """Each call whose input feeds another parameter now, or none. The value is the argument that
    the change wrote for the parameter before, with what the call read by position."""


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
    reused = _find_reused_names(variables, renames, operation.renamed_from, history, None)
    _validate_no_reader_of_a_reused_name(graph, reused, None)
    names = Names(variables=renames)
    return DefinitionChange(replace(build_renamed_graph(graph, names), variables=variables), names)


def build_function_change(
    graph: WorkflowGraph,
    operation: UpdateFunction,
    history: NameHistory,
    bridges: Bridges,
    unstated_inputs: Set[str],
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
        reused = _find_reused_names(
            parameters, renames, operation.renamed_from, history, function.name
        )
        _validate_no_reader_of_a_reused_name(graph, reused, function.name)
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
    dropped = tuple(
        DroppedValue(
            call.step_id,
            history.find_original_parameter(function.name, parameter) or parameter,
            value,
        )
        for call in _list_calls(graph, function.name)
        for parameter, value in call.arguments
        if renames.get(parameter, parameter) is None and not isinstance(value, Reference)
    )
    return _build_change_with_moved_inputs(
        graph, bridges, unstated_inputs, function, DefinitionChange(changed, names, dropped)
    )


def _build_change_with_moved_inputs(
    before: WorkflowGraph,
    bridges: Bridges,
    unstated_inputs: Set[str],
    function: FunctionDefinition,
    change: DefinitionChange,
) -> DefinitionChange:
    """Where the parameter that took each call's input is gone or is no longer first, the input
    goes with it or becomes its argument, so it never reaches the parameter now first. An input
    that a call reads by position is the one that ``before`` and its bridges give it, except
    that of ``unstated_inputs``, which no operation asked for."""
    graph, names = change.graph, change.names
    name = names.functions.get(function.name) or function.name
    taken = find_call_input_parameter(function)
    renames = names.parameters[function.name]
    moved_to = None if taken is None else renames.get(taken.name, taken.name)
    taken_now = find_call_input_parameter(get_function_named(graph, name))
    if (taken is None and taken_now is None) or (
        taken_now is not None and taken_now.name == moved_to
    ):
        return change
    moved_inputs: dict[str, tuple[str, Reference] | None] = {}
    for call in _list_calls(before, function.name):
        is_flowing = is_read_by_position(before, call)
        given = None if is_by_position(call.input) else call.input
        if is_flowing:
            is_stated = call.step_id not in unstated_inputs
            flow = find_flow(before, bridges, call.step_id) if is_stated else None
            given = flow if isinstance(flow, Reference) else None
        moved = cast(CallStep, get_step(graph, call.step_id))
        entry = None if moved_to is None or given is None else (moved_to, given)
        moved_inputs[call.step_id] = entry if is_flowing else None
        arguments = moved.arguments if entry is None else (*moved.arguments, entry)
        graph = build_graph_with_step(
            graph, call.step_id, replace(moved, input=BY_POSITION, arguments=arguments)
        )
    return replace(change, graph=graph, moved_inputs=moved_inputs)


def _list_calls(graph: WorkflowGraph, function_name: str) -> list[CallStep]:
    return [
        step
        for step in iterate_graph_steps(graph)
        if isinstance(step, CallStep) and step.function_name == function_name
    ]


def build_function_removal(graph: WorkflowGraph, operation: RemoveFunction) -> DefinitionChange:
    function = get_function_named(graph, operation.name)
    for call in _list_calls(graph, function.name):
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


def _find_reused_names(
    after: Sequence[Variable],
    renames: Mapping[str, str | None],
    renamed_from: Mapping[str, str],
    history: NameHistory,
    function_name: str | None,
) -> dict[str, str | None]:
    """Each name of ``after`` that the edit took from another definition, with the name that its
    definition had before, or None where the definition is new."""
    reused: dict[str, str | None] = {}
    for variable in after:
        old_name = renamed_from.get(variable.name, variable.name)
        if old_name in renames and old_name == variable.name:
            continue
        if history.is_removed(variable.name, function_name) or (
            variable.name in renames and renames[variable.name] is None
        ):
            reused[variable.name] = None if old_name == variable.name else old_name
    return reused


def _validate_no_reader_of_a_reused_name(
    graph: WorkflowGraph, reused: Mapping[str, str | None], function_name: str | None
) -> None:
    """A read of a name that is gone would read what takes the name, with nothing to show it."""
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
            name, old_name = reference.name, reused[reference.name]
            remedy = f"{build_reader_remedy(graph, slot, 'value')} in an operation before this one"
            if old_name is None:
                taken = f"removes the {kind} {name!r} and gives its name to a new one"
                remedy = f"{remedy}, or leave {name!r} in the list that removed it"
            else:
                taken = f"gives that name to the {kind} that was {old_name!r}"
            raise RemovedVariableReadError(
                f"{build_owner_text(slot)} reads {name!r} as {build_slot_text(slot.slot)}, and "
                f"this edit {taken}; {remedy}"
            )
