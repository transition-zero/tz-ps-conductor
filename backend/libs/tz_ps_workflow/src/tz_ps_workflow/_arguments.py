from __future__ import annotations

import copy
import inspect
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from typing import Any, Final

from tz_ps_workflow._graph import StepCall
from tz_ps_workflow._names import validate_keyword_name, validate_step_id
from tz_ps_workflow._references import Reference
from tz_ps_workflow._step import (
    get_step_definition,
    validate_importable_step,
    validate_step_return_type,
)
from tz_ps_workflow._types import get_annotations
from tz_ps_workflow._values import validate_argument_value, validate_value_type
from tz_ps_workflow.errors import MissingArgumentError, UnknownArgumentError, set_refusal_place

_POSITIONAL: Final = (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
_KEYWORDLESS_KINDS: Final = {
    inspect.Parameter.POSITIONAL_ONLY: "a positional-only parameter",
    inspect.Parameter.VAR_POSITIONAL: "a * parameter",
}
_VARIADIC_KINDS: Final = (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD)


@dataclass(frozen=True)
class StepArguments:
    positional: tuple[object, ...]
    keywords: dict[str, object]


@dataclass(frozen=True)
class WrittenCall:
    """The one form a generated call takes."""

    positional: tuple[object, ...]
    keywords: tuple[tuple[str, object], ...]


@dataclass(frozen=True)
class BoundArgument:
    name: str
    value: object
    annotation: Any


def build_step_call(
    previous: Reference | None,
    step_id: str,
    function: Callable[..., object],
    arguments: StepArguments,
) -> StepCall:
    """``previous`` is what the step reads when it names no input. A reference's type is
    checked when the step joins its workflow."""
    with set_refusal_place(step_id):
        _validate_step(step_id, function)
        call = StepCall(
            step_id,
            function,
            _build_arguments_with_input(previous, function, arguments),
            tuple(arguments.keywords.items()),
        )
        _validate_plain_arguments(call)
    # A copy, because the caller can still change a list or dict it passed after the check.
    return copy.deepcopy(call)


def bind_arguments(step_call: StepCall) -> dict[str, object]:
    """Each argument under the name of its parameter, in the order of the signature, whatever
    form the call gave it in. An entry of a ``**`` parameter comes under its own name, in the
    order of the call, and the members of a ``*`` parameter come as one tuple under the
    parameter's name. Raises ``UnknownArgumentError`` for a ``**`` entry with the name of a
    positional-only or a ``*`` parameter, given or not."""
    signature = inspect.signature(step_call.function)
    bound = _build_bound_arguments(signature, step_call)
    return dict(_iterate_named_values(signature, bound))


def build_written_call(call: StepCall) -> WrittenCall:
    """Binds the call to the step's signature, so two calls that differ only in the form of
    their arguments are written one way: see decision 14 of #1438."""
    signature = inspect.signature(call.function)
    bound = _build_bound_arguments(signature, call)
    last = _find_last_positional_index(signature, bound)
    places = {name: index for index, name in enumerate(signature.parameters)}
    positional = _build_positional_values(signature, bound, places, last)
    return WrittenCall(positional, _build_keyword_values(signature, bound, places, last))


def build_call_as_given(call: StepCall) -> WrittenCall:
    """Every argument in the form the call gave it, which the generator wrote before #1996.
    Nothing writes this form: it reads a module stored then."""
    return WrittenCall(call.arguments, call.keywords)


def _find_last_positional_index(signature: inspect.Signature, bound: inspect.BoundArguments) -> int:
    """The last parameter written by position. A positional-only parameter must be, and so
    must every parameter before a ``*`` parameter the call gives members for, or a keyword
    argument would come before a positional one. Otherwise only the input is."""
    parameters = list(signature.parameters.values())
    for index, parameter in reversed(list(enumerate(parameters))):
        if parameter.kind is inspect.Parameter.VAR_POSITIONAL and bound.arguments.get(
            parameter.name
        ):
            return index
        if parameter.kind is inspect.Parameter.POSITIONAL_ONLY:
            return index
    return 0 if parameters and parameters[0].kind in _POSITIONAL else -1


def _build_positional_values(
    signature: inspect.Signature,
    bound: inspect.BoundArguments,
    places: Mapping[str, int],
    last: int,
) -> tuple[object, ...]:
    values: list[object] = []
    for name, value in bound.arguments.items():
        if places[name] > last:
            continue
        if signature.parameters[name].kind is inspect.Parameter.VAR_POSITIONAL:
            values.extend(value)
        else:
            values.append(value)
    return tuple(values)


def _build_keyword_values(
    signature: inspect.Signature,
    bound: inspect.BoundArguments,
    places: Mapping[str, int],
    last: int,
) -> tuple[tuple[str, object], ...]:
    """A ``**`` entry comes last, in name order, so the order of a client's JSON object never
    reaches the text."""
    named: list[tuple[str, object]] = []
    entries: dict[str, object] = {}
    for name, value in bound.arguments.items():
        if signature.parameters[name].kind is inspect.Parameter.VAR_KEYWORD:
            entries = dict(value)
        elif places[name] > last:
            named.append((name, value))
    return (*named, *sorted(entries.items()))


def iterate_bound_arguments(call: StepCall) -> Iterator[BoundArgument]:
    signature = inspect.signature(call.function)
    annotations = get_annotations(call.function)
    for name, value in _iterate_bound_values(signature, _build_bound_arguments(signature, call)):
        yield BoundArgument(name, value, annotations[name])


def _validate_step(step_id: str, function: Callable[..., object]) -> None:
    validate_step_id(step_id)
    get_step_definition(function)
    validate_importable_step(function)
    validate_step_return_type(function)


def _build_arguments_with_input(
    previous: Reference | None, function: Callable[..., object], arguments: StepArguments
) -> tuple[object, ...]:
    """A step whose arguments leave its first parameter unbound reads the step before it."""
    if previous is not None and _is_first_parameter_unbound(function, arguments):
        return (previous, *arguments.positional)
    return arguments.positional


def _is_first_parameter_unbound(function: Callable[..., object], arguments: StepArguments) -> bool:
    input_name = find_input_name(function)
    if input_name is None:
        return False
    return not arguments.positional and input_name not in arguments.keywords


def find_input_name(function: Callable[..., object]) -> str | None:
    """The parameter through which a step that names no input reads the step before it."""
    first = next(iter(inspect.signature(function).parameters.values()), None)
    return first.name if first is not None and first.kind in _POSITIONAL else None


def _validate_plain_arguments(call: StepCall) -> None:
    for argument in iterate_bound_arguments(call):
        if not isinstance(argument.value, Reference):
            with set_refusal_place(call.step_id, argument.name):
                place = call.build_argument_place(argument.name)
                validate_argument_value(argument.value, place)
                validate_value_type(argument.value, argument.annotation, place)


def _build_bound_arguments(signature: inspect.Signature, call: StepCall) -> inspect.BoundArguments:
    keywords = dict(call.keywords)
    for name in keywords:
        validate_keyword_name(call.step_id, name)
    try:
        signature.bind_partial(*call.arguments, **keywords)
    except TypeError as error:
        raise UnknownArgumentError(f"step {call.step_id!r}: {error}") from error
    _validate_entry_names(call, signature)
    try:
        return signature.bind(*call.arguments, **keywords)
    except TypeError as error:
        missing = _find_missing_parameter(signature, call, keywords)
        if missing is None:
            raise MissingArgumentError(f"step {call.step_id!r}: {error}") from error
        with set_refusal_place(call.step_id, missing):
            raise MissingArgumentError(
                f"step {call.step_id!r}: the argument {missing!r} has no value"
            ) from error


def _find_missing_parameter(
    signature: inspect.Signature, call: StepCall, keywords: dict[str, object]
) -> str | None:
    """The first parameter the call gives no value and that has no default, so a refusal
    names the field the editor must fill."""
    given = signature.bind_partial(*call.arguments, **keywords).arguments
    for name, parameter in signature.parameters.items():
        is_filled = name in given or parameter.default is not inspect.Parameter.empty
        if not is_filled and parameter.kind not in _VARIADIC_KINDS:
            return name
    return None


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


def _iterate_named_values(
    signature: inspect.Signature, bound: inspect.BoundArguments
) -> Iterator[tuple[str, object]]:
    for name, value in bound.arguments.items():
        if signature.parameters[name].kind is inspect.Parameter.VAR_KEYWORD:
            yield from value.items()
        else:
            yield name, value


def _validate_entry_names(call: StepCall, signature: inspect.Signature) -> None:
    """After a bind, a keyword with the name of a parameter that takes no keyword is a ``**``
    entry."""
    for name, _ in call.keywords:
        parameter = signature.parameters.get(name)
        if parameter is not None and parameter.kind in _KEYWORDLESS_KINDS:
            with set_refusal_place(call.step_id, name):
                raise UnknownArgumentError(
                    f"step {call.step_id!r}: the keyword {name!r} is also the name of "
                    f"{_KEYWORDLESS_KINDS[parameter.kind]}, so no one name holds each argument"
                )
