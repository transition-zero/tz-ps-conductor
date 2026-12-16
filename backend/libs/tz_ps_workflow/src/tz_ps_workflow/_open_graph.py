"""An open graph holds ``BY_POSITION`` where a node reads by position, in place of the
reference that a builder binds. A node can then be added, moved or removed with no read of a
node below it to rewrite, and ``build_bound_graph`` binds each one again."""

from __future__ import annotations

from collections.abc import Callable, Container, Iterable
from dataclasses import replace
from typing import Final, TypeAlias, cast

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._condition_steps import BRANCH_INPUT
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._references import LoopInput, Output, Reference, Var

# A branch built on its own already holds this in place of what flows into it.
BY_POSITION: Final = BRANCH_INPUT

_Convert: TypeAlias = Callable[[str, object, Reference | None], object]
"""The id of a node, the value of its slot and what stands above it, to the slot's value in
the other form."""


def build_open_graph(graph: WorkflowGraph) -> WorkflowGraph:
    return _build_converted_graph(graph, _build_open_value)


def build_bound_graph(graph: WorkflowGraph) -> WorkflowGraph:
    """A node that reads by position with nothing above it holds None."""
    return _build_converted_graph(graph, _build_bound_value)


def build_open_steps(steps: Iterable[Step], ids_by_position: Container[str]) -> tuple[Step, ...]:
    """``steps`` are those of a ``Branch`` that no condition holds yet, and ``ids_by_position``
    names each node of it, at any level, whose call named no input. An input that a call names
    stays named, also where it names the node directly above."""

    def build_value(step_id: str, value: object, _above: Reference | None) -> object:
        return BY_POSITION if step_id in ids_by_position else value

    return _build_converted_steps(steps, BRANCH_INPUT, build_value)


def find_function_input(function: FunctionDefinition) -> Reference | None:
    """What the first step of the function reads when it names no input."""
    parameter = find_call_input_parameter(function)
    return None if parameter is None else Var(parameter.name)


def _build_open_value(_step_id: str, value: object, above: Reference | None) -> object:
    return BY_POSITION if value is None or value == above else value


def _build_bound_value(_step_id: str, value: object, above: Reference | None) -> object:
    return above if is_by_position(value) else value


def is_by_position(value: object) -> bool:
    return isinstance(value, Output) and value == BY_POSITION


def _build_converted_graph(graph: WorkflowGraph, convert: _Convert) -> WorkflowGraph:
    functions = tuple(
        replace(
            function,
            steps=_build_converted_steps(function.steps, find_function_input(function), convert),
        )
        for function in graph.functions
    )
    return replace(
        graph, functions=functions, steps=_build_converted_steps(graph.steps, None, convert)
    )


def _build_converted_steps(
    steps: Iterable[Step], above: Reference | None, convert: _Convert
) -> tuple[Step, ...]:
    # A block of steps holds no finished-when test, so each converted item is a step.
    return cast("tuple[Step, ...]", _build_converted_block(steps, above, convert))


def _build_converted_block(
    items: Iterable[Step | FinishCheck], above: Reference | None, convert: _Convert
) -> tuple[Step | FinishCheck, ...]:
    converted: list[Step | FinishCheck] = []
    for item in items:
        if isinstance(item, FinishCheck):
            converted.append(item)
            continue
        converted.append(_build_converted_step(item, above, convert))
        above = Output(item.step_id)
    return tuple(converted)


def _build_converted_step(step: Step, above: Reference | None, convert: _Convert) -> Step:
    match step:
        case StepCall():
            return _build_converted_call(step, above, convert)
        case CallStep():
            return replace(
                step, input=cast("Reference | None", convert(step.step_id, step.input, above))
            )
        case ConditionStep():
            return replace(
                step,
                branch_input=cast(
                    "Reference | None", convert(step.step_id, step.branch_input, above)
                ),
                then=_build_converted_steps(step.then, above, convert),
                otherwise=_build_converted_steps(step.otherwise, above, convert),
            )
        case LoopStep():
            return replace(
                step,
                start=cast(Reference, convert(step.step_id, step.start, above)),
                body=_build_converted_block(step.body, LoopInput(), convert),
            )
        case ForEachStep():
            return replace(
                step,
                start=cast(Reference, convert(step.step_id, step.start, above)),
                steps=_build_converted_steps(step.steps, LoopInput(), convert),
            )


def _build_converted_call(call: StepCall, above: Reference | None, convert: _Convert) -> StepCall:
    """An open call holds its input first in ``arguments``, however the call gave it."""
    input_name = find_input_name(call.function)
    if input_name is None:
        return call
    keywords = dict(call.keywords)
    given: object = BY_POSITION
    rest: tuple[object, ...] = ()
    if call.arguments:
        given, rest = call.arguments[0], call.arguments[1:]
    elif input_name in keywords:
        given = keywords.pop(input_name)
    # A None given as the input is a plain value, where an absent input reads by position.
    value = None if given is None else convert(call.step_id, given, above)
    arguments = (value, *rest)
    if value is None and given is not None:
        # Nothing stands above. With later arguments by position, the input cannot be left out.
        arguments = (given, *rest) if rest else ()
    return replace(call, arguments=arguments, keywords=tuple(keywords.items()))
