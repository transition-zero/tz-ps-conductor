from __future__ import annotations

import dataclasses
import functools
import operator
import types
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any, Final, Union, get_args, get_origin, get_type_hints

from pydantic import BaseModel
from tz_ps_models import NetworkRef

from tz_ps_workflow._step_definition import is_step_enum
from tz_ps_workflow.errors import UnresolvedAnnotationError, UnsupportedVariableTypeError

_VARIABLE_TYPES: Final = frozenset({bool, int, float, str})
# The name is the Python class name that a stored form's variable type carries.
_VARIABLE_TYPE_LABELS: Final = {
    "NetworkRef": "Network",
    "str": "Text",
    "int": "Whole number",
    "float": "Number",
    "bool": "True or false",
}
_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})


@dataclass(frozen=True)
class VariableTypeDescription:
    name: str
    label: str


def list_variable_types() -> tuple[VariableTypeDescription, ...]:
    return tuple(
        VariableTypeDescription(name=name, label=label)
        for name, label in _VARIABLE_TYPE_LABELS.items()
    )


def list_parameter_types() -> tuple[VariableTypeDescription, ...]:
    """A function takes a loaded network, so ``Network`` takes the place of ``NetworkRef``."""
    return (
        VariableTypeDescription(name="Network", label=_VARIABLE_TYPE_LABELS["NetworkRef"]),
        *(held for held in list_variable_types() if held.name != "NetworkRef"),
    )


def validate_variable_type(name: str, value_type: type) -> None:
    if value_type in _VARIABLE_TYPES or is_step_enum(value_type):
        return
    if remove_metadata(value_type) is NetworkRef:
        raise UnsupportedVariableTypeError(
            f"the variable {name!r} names a network; add it with add_network_variable"
        )
    raise UnsupportedVariableTypeError(
        f"the variable {name!r} has the type {build_type_text(value_type)}; a variable holds a "
        "bool, int, float, str or an Enum that a step module defines, and a network variable "
        "comes from add_network_variable"
    )


def is_assignable(source: object, target: object) -> bool:
    """Whether a value of the type ``source`` may go where ``target`` is declared, with
    ``int`` accepted for ``float`` as type checkers accept it."""
    target = remove_metadata(target)
    if Any in (source, target) or target is object or source == target:
        return True
    if get_origin(target) in _UNION_ORIGINS:
        return any(is_assignable(source, member) for member in get_args(target))
    if not (isinstance(source, type) and isinstance(target, type)):
        return False
    return issubclass(source, target) or (target is float and issubclass(source, int))


def find_field_type(owner: object, name: str) -> object | None:
    """A field of a pydantic model or a dataclass, with the type arguments of a generic one,
    such as ``LoopResult[Network]``, put in place of its type parameters."""
    origin = get_origin(owner) or owner
    field_type = _list_field_types(origin).get(name)
    parameters: tuple[object, ...] = getattr(origin, "__type_params__", ())
    substitution: dict[object, object] = dict(zip(parameters, get_args(owner), strict=False))
    return substitution.get(field_type, field_type)


def _list_field_types(origin: object) -> dict[str, object]:
    if not isinstance(origin, type):
        return {}
    if issubclass(origin, BaseModel):
        return {name: field.annotation for name, field in origin.model_fields.items()}
    if dataclasses.is_dataclass(origin):
        hints = _get_field_hints(origin)
        return {field.name: hints[field.name] for field in dataclasses.fields(origin)}
    return {}


def _get_field_hints(origin: type) -> dict[str, Any]:
    try:
        return get_type_hints(origin)
    # An annotation is evaluated as an expression, so any error can come out of it.
    except Exception as error:
        raise UnresolvedAnnotationError(
            f"the output type {origin.__name__!r} has a field annotation that Python cannot "
            f"resolve: {error}"
        ) from error


def get_return_type(function: Callable[..., object]) -> object:
    return remove_metadata(get_annotations(function)["return"])


def get_annotations(function: Callable[..., object]) -> dict[str, Any]:
    try:
        # The extras keep an ``Annotated`` constraint, so the value check can enforce it.
        return get_type_hints(function, include_extras=True)
    # An annotation is evaluated as an expression, so any error can come out of it.
    except Exception as error:
        raise UnresolvedAnnotationError(
            f"the step {function.__name__!r} has an annotation that Python cannot resolve: {error}"
        ) from error


def remove_metadata(annotation: object) -> object:
    if get_origin(annotation) is Annotated:
        return remove_metadata(get_args(annotation)[0])
    arguments = get_args(annotation)
    plain_arguments = tuple(remove_metadata(argument) for argument in arguments)
    if plain_arguments == arguments:
        return annotation
    return _build_generic(annotation, plain_arguments)


def _build_generic(annotation: object, arguments: tuple[object, ...]) -> object:
    origin = get_origin(annotation)
    if origin in _UNION_ORIGINS:
        return functools.reduce(operator.or_, arguments)
    return origin[arguments]  # type: ignore[index]


def build_type_text(annotation: object) -> str:
    return annotation.__name__ if isinstance(annotation, type) else str(annotation)
