from __future__ import annotations

import keyword
import math
from collections.abc import Callable, Iterable
from enum import Enum
from typing import Any, Final

from pydantic import BaseModel, ConfigDict, TypeAdapter, ValidationError
from tz_ps_models import NetworkRef

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._references import Reference
from tz_ps_workflow._step_definition import is_step_class, is_step_enum
from tz_ps_workflow._types import build_type_text
from tz_ps_workflow.errors import TypeMismatchError, UnsupportedValueError

# A model's own config refuses a second one, so the annotation sits inside a tuple.
_STRICT: Final = ConfigDict(strict=True, arbitrary_types_allowed=True)

# The JSON form of a workflow keeps a key that starts with this for a reference, a change or a
# condition.
_RESERVED_KEY_PREFIX: Final = "$"


def validate_plain_value(value: object, place: str) -> None:
    if not _is_plain_value(value):
        raise UnsupportedValueError(
            f"{place} holds {value!r}, which is not a plain value: None, a bool, int, finite "
            "float or str, a list or dict of these, a member of an Enum that a step module "
            "defines, a NetworkRef, or a pydantic model that a step module defines, whose "
            "fields hold these and build the model again. A dict key is not a model, and not a "
            f"str that starts with '{_RESERVED_KEY_PREFIX}'. A group of values is a model, not "
            "a tuple, and a network goes from step to step as a reference"
        )


def build_written_fields(model: BaseModel) -> dict[str, object]:
    """A field that holds its default is left out, as a person writes the call."""
    written = model.model_dump(exclude_defaults=True)
    return {name: getattr(model, name) for name in type(model).model_fields if name in written}


def validate_argument_value(value: object, place: str) -> None:
    """A step argument may also be a change, such as ``Add(Var("step_mw"))``; a change's
    reference is checked when the step joins its workflow."""
    if not isinstance(value, AttributeChange):
        validate_plain_value(value, place)
        return
    operand = value.value
    if isinstance(operand, Reference):
        return
    if not _is_plain_value(operand) or isinstance(operand, list | dict | BaseModel):
        raise UnsupportedValueError(
            f"{place} holds {value!r}, whose value must be a reference or one plain value that "
            "is not a collection, a NetworkRef or a model"
        )
    validate_value_type(operand, value.operand_type, place)


def validate_value_type(value: object, annotation: Any, place: str) -> None:
    """Strict, and the value must come through unchanged, because the generated module
    passes the value as it is written."""
    adapter = _build_adapter(value, annotation, place)
    try:
        (checked,) = adapter.validate_python((value,))
    except ValidationError as error:
        raise _build_mismatch(value, annotation, place) from error
    if checked != value:
        raise _build_mismatch(value, annotation, place)


def _build_adapter(value: object, annotation: Any, place: str) -> TypeAdapter[tuple[object]]:
    try:
        return TypeAdapter(tuple[annotation], config=_STRICT)
    # pydantic raises a PydanticUserError, or its SchemaError, which it does not export.
    except Exception as error:
        raise TypeMismatchError(
            f"{place} holds {value!r}, which pydantic cannot check against "
            f"{build_type_text(annotation)}"
        ) from error


def _build_mismatch(value: object, annotation: object, place: str) -> TypeMismatchError:
    return TypeMismatchError(f"{place} holds {value!r}, which is not {build_type_text(annotation)}")


def _is_plain_value(value: object) -> bool:
    if isinstance(value, Enum):
        return is_step_enum(type(value)) and _is_named_member(value)
    is_plain = _IS_PLAIN_BY_TYPE.get(type(value))
    if is_plain is not None:
        return is_plain(value)
    return isinstance(value, BaseModel) and _is_plain_model(value)


def _is_plain_model(model: BaseModel) -> bool:
    model_class = type(model)
    fields = {name: getattr(model, name) for name in model_class.model_fields}
    if not (is_step_class(model_class) and _is_plain_collection(fields.values())):
        return False
    return _is_built_again(model)


def _is_built_again(model: BaseModel) -> bool:
    """An alias, an extra field or a validator that changes a value can make the written call
    build another model."""
    try:
        return type(model).model_validate(build_written_fields(model)) == model
    except ValidationError:
        return False


def _is_named_member(member: Enum) -> bool:
    """Whether ``Class.NAME`` in the generated module gives the member back. A combination of
    flags has no such name."""
    name = member.name
    if not (isinstance(name, str) and name.isidentifier() and not keyword.iskeyword(name)):
        return False
    return getattr(type(member), name, None) is member


def _is_plain_collection(members: Iterable[object]) -> bool:
    return all(_is_plain_value(member) for member in members)


def _is_plain_mapping(entries: dict[object, object]) -> bool:
    return all(_is_plain_key(key) for key in entries) and _is_plain_collection(entries.values())


def _is_plain_key(key: object) -> bool:
    if isinstance(key, BaseModel):
        return False
    is_reserved = type(key) is str and key.startswith(_RESERVED_KEY_PREFIX)
    return not is_reserved and _is_plain_value(key)


def _is_always_plain(value: object) -> bool:
    return True


# Exact types, because a subclass such as numpy.float64 writes itself as a call.
_IS_PLAIN_BY_TYPE: Final[dict[type, Callable[[Any], bool]]] = {
    type(None): _is_always_plain,
    bool: _is_always_plain,
    int: _is_always_plain,
    str: _is_always_plain,
    float: math.isfinite,
    list: _is_plain_collection,
    dict: _is_plain_mapping,
    NetworkRef: _is_always_plain,
}
