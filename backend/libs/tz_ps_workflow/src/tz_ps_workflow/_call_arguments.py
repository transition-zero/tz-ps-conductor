"""Read and write the arguments of a step call by name, for a call that may still lack some."""

from __future__ import annotations

import inspect
from collections.abc import Mapping
from dataclasses import replace

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._graph import StepCall


def read_call_arguments(call: StepCall) -> dict[str, object]:
    """As ``bind_arguments``, and refuses nothing: the builder refuses a call that lacks an
    argument or holds an unknown one, once the edit is whole."""
    named: dict[str, object] = {}
    given = list(call.arguments)
    for parameter in inspect.signature(call.function).parameters.values():
        if not given:
            break
        if parameter.kind is inspect.Parameter.VAR_POSITIONAL:
            named[parameter.name] = tuple(given)
            break
        named[parameter.name] = given.pop(0)
    return {**named, **dict(call.keywords)}


def build_call_with_arguments(call: StepCall, named: Mapping[str, object]) -> StepCall:
    """By position goes the input, and each argument that Python takes no other way."""
    parameters = list(inspect.signature(call.function).parameters.values())
    keywords = dict(named)
    positional: list[object] = []
    for parameter in parameters[: _calculate_positional_count(call, parameters, named)]:
        if parameter.name not in keywords:
            break
        value = keywords.pop(parameter.name)
        if parameter.kind is inspect.Parameter.VAR_POSITIONAL and isinstance(value, list | tuple):
            positional.extend(value)
        else:
            positional.append(value)
    return replace(call, arguments=tuple(positional), keywords=tuple(keywords.items()))


def _calculate_positional_count(
    call: StepCall, parameters: list[inspect.Parameter], named: Mapping[str, object]
) -> int:
    forced = [
        index + 1
        for index, parameter in enumerate(parameters)
        if parameter.kind is inspect.Parameter.POSITIONAL_ONLY
        or (parameter.kind is inspect.Parameter.VAR_POSITIONAL and named.get(parameter.name))
    ]
    return max((*forced, 0 if find_input_name(call.function) is None else 1), default=0)
