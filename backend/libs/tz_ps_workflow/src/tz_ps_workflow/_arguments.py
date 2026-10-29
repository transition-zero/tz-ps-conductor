from __future__ import annotations

import copy
import inspect
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any, Final

from tz_ps_workflow._graph import StepCall, WorkflowGraph
from tz_ps_workflow._names import validate_keyword_name, validate_step_id
from tz_ps_workflow._references import Output, Var
from tz_ps_workflow._step import get_step_definition, validate_importable_step
from tz_ps_workflow._types import (
    build_type_text,
    get_annotations,
    get_return_type,
    is_assignable,
)
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    DuplicateStepError,
    MissingArgumentError,
    TypeMismatchError,
    UnknownArgumentError,
)

_POSITIONAL: Final = (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)


@dataclass(frozen=True)
class StepArguments:
    positional: tuple[object, ...]
    keywords: dict[str, object]


def build_step_call(
    graph: WorkflowGraph, step_id: str, function: Callable[..., object], arguments: StepArguments
) -> StepCall:
    _validate_new_step(graph, step_id, function)
    # A copy, because the caller can still change a list or dict it passed after the check.
    owned = copy.deepcopy(arguments)
    call = StepCall(
        step_id,
        function,
        _build_arguments_with_input(graph, function, owned),
        tuple(owned.keywords.items()),
    )
    _validate_arguments(graph, call)
    return call


def _validate_new_step(graph: WorkflowGraph, step_id: str, function: Callable[..., object]) -> None:
    validate_step_id(step_id)
    if graph.find_step(step_id) is not None:
        raise DuplicateStepError(f"the workflow {graph.name!r} already has a step {step_id!r}")
    get_step_definition(function)
    validate_importable_step(function)


def _build_arguments_with_input(
    graph: WorkflowGraph, function: Callable[..., object], arguments: StepArguments
) -> tuple[object, ...]:
    """A step whose arguments leave its first parameter unbound reads the step before it."""
    if graph.steps and _is_first_parameter_unbound(function, arguments):
        return (Output(graph.steps[-1].step_id), *arguments.positional)
    return arguments.positional


def _is_first_parameter_unbound(function: Callable[..., object], arguments: StepArguments) -> bool:
    first = next(iter(inspect.signature(function).parameters.values()), None)
    if first is None or first.kind not in _POSITIONAL:
        return False
    return not arguments.positional and first.name not in arguments.keywords


def _validate_arguments(graph: WorkflowGraph, call: StepCall) -> None:
    signature = inspect.signature(call.function)
    annotations = get_annotations(call.function)
    for name, value in _iterate_bound_values(signature, _build_bound_arguments(signature, call)):
        place = f"step {call.step_id!r}, argument {name!r},"
        _validate_argument(graph, value, annotations[name], place)


def _build_bound_arguments(signature: inspect.Signature, call: StepCall) -> inspect.BoundArguments:
    keywords = dict(call.keywords)
    for name in keywords:
        validate_keyword_name(call.step_id, name)
    try:
        signature.bind_partial(*call.arguments, **keywords)
    except TypeError as error:
        raise UnknownArgumentError(f"step {call.step_id!r}: {error}") from error
    try:
        return signature.bind(*call.arguments, **keywords)
    except TypeError as error:
        raise MissingArgumentError(f"step {call.step_id!r}: {error}") from error


def _iterate_bound_values(
    signature: inspect.Signature, bound: inspect.BoundArguments
) -> Iterator[tuple[str, object]]:
    for name, value in bound.arguments.items():
        kind = signature.parameters[name].kind
        if kind is inspect.Parameter.VAR_POSITIONAL:
            yield from ((name, member) for member in value)
        elif kind is inspect.Parameter.VAR_KEYWORD:
            yield from ((name, entry) for entry in value.values())
        else:
            yield name, value


def _validate_argument(graph: WorkflowGraph, value: object, annotation: Any, place: str) -> None:
    if isinstance(value, Var | Output):
        _validate_reference_type(_get_reference_type(graph, value), annotation, place)
    else:
        validate_plain_value(value, place)
        validate_value_type(value, annotation, place)


def _get_reference_type(graph: WorkflowGraph, reference: Var | Output) -> object:
    if isinstance(reference, Var):
        return graph.get_variable(reference.name).value_type
    return get_return_type(graph.get_step(reference.step_id).function)


def _validate_reference_type(source: object, target: object, place: str) -> None:
    if not is_assignable(source, target):
        raise TypeMismatchError(
            f"{place} reads {build_type_text(source)}, which is not {build_type_text(target)}"
        )
