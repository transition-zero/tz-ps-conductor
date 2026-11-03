from __future__ import annotations

import functools
import operator
import types
from collections.abc import Callable
from typing import Annotated, Any, Final, Union, get_args, get_origin, get_type_hints

from pydantic import BaseModel
from tz_ps_models import NetworkRef

from tz_ps_workflow._step import is_step_enum
from tz_ps_workflow.errors import UnresolvedAnnotationError, UnsupportedVariableTypeError

_VARIABLE_TYPES: Final = frozenset({bool, int, float, str, NetworkRef})
_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})


def validate_variable_type(name: str, value_type: type) -> None:
    if value_type in _VARIABLE_TYPES or is_step_enum(value_type):
        return
    raise UnsupportedVariableTypeError(
        f"the variable {name!r} has the type {build_type_text(value_type)}; a variable holds a "
        "NetworkRef, bool, int, float, str or an Enum that a step module defines"
    )


def is_assignable(source: object, target: object) -> bool:
    """Whether a value of the type ``source`` may go where ``target`` is declared, with
    ``int`` accepted for ``float`` as type checkers accept it."""
    target = _remove_metadata(target)
    if Any in (source, target) or target is object or source == target:
        return True
    if get_origin(target) in _UNION_ORIGINS:
        return any(is_assignable(source, member) for member in get_args(target))
    if not (isinstance(source, type) and isinstance(target, type)):
        return False
    return issubclass(source, target) or (target is float and issubclass(source, int))


def find_field_type(owner: object, name: str) -> object | None:
    if not (isinstance(owner, type) and issubclass(owner, BaseModel)):
        return None
    field = owner.model_fields.get(name)
    return None if field is None else field.annotation


def get_return_type(function: Callable[..., object]) -> object:
    return _remove_metadata(get_annotations(function)["return"])


def get_annotations(function: Callable[..., object]) -> dict[str, Any]:
    try:
        # The extras keep an ``Annotated`` constraint, so the value check can enforce it.
        return get_type_hints(function, include_extras=True)
    # An annotation is evaluated as an expression, so any error can come out of it.
    except Exception as error:
        raise UnresolvedAnnotationError(
            f"the step {function.__name__!r} has an annotation that Python cannot resolve: {error}"
        ) from error


def _remove_metadata(annotation: object) -> object:
    if get_origin(annotation) is Annotated:
        return _remove_metadata(get_args(annotation)[0])
    arguments = get_args(annotation)
    plain_arguments = tuple(_remove_metadata(argument) for argument in arguments)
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
