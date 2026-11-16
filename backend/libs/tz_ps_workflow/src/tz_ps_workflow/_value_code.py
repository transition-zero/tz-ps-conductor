from __future__ import annotations

from enum import Enum
from typing import Final, TypeAlias

from pydantic import BaseModel

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._layout import Bracketed, Code, ValueCode, build_flat_text
from tz_ps_workflow._names import (
    BRANCH_START_NAME,
    LOOP_INPUT_NAME,
    LOOP_ITEM_NAME,
    build_output_name,
)
from tz_ps_workflow._references import (
    BranchStart,
    BranchValue,
    LoopInput,
    LoopItem,
    Output,
    ReadsFields,
    Var,
)
from tz_ps_workflow._values import build_written_fields

_Collection: TypeAlias = list[object] | dict[object, object]

_BRACKETS: Final = {list: ("[", "]"), dict: ("{", "}")}


def build_value_code(value: object, prefix: str = "") -> ValueCode:
    if isinstance(value, Var):
        return f"{prefix}{value.name}"
    if isinstance(value, Output):
        return f"{prefix}{build_output_name(value.step_id)}{_build_attribute_text(value)}"
    if isinstance(value, LoopInput):
        return f"{prefix}{LOOP_INPUT_NAME}"
    if isinstance(value, LoopItem):
        return f"{prefix}{LOOP_ITEM_NAME}"
    if isinstance(value, BranchStart):
        return f"{prefix}{BRANCH_START_NAME}{_build_attribute_text(value)}"
    if isinstance(value, BranchValue):
        return f"{prefix}{value.name}"
    if isinstance(value, Enum):
        return f"{prefix}{type(value).__name__}.{value.name}"
    if isinstance(value, AttributeChange):
        changed = (build_value_code(value.value),)
        return Bracketed(f"{prefix}{type(value).__name__}(", changed, ")")
    if isinstance(value, BaseModel):
        return Bracketed(f"{prefix}{type(value).__name__}(", _build_field_items(value), ")")
    if isinstance(value, tuple):
        return _build_tuple_code(value, prefix)
    if isinstance(value, list | dict) and value:
        return _build_collection_code(value, prefix)
    return f"{prefix}{_build_literal(value)}"


def build_string_literal(text: str) -> str:
    """Double quotes unless the text holds more of them than single quotes, as ruff formats."""
    quote = "'" if text.count('"') > text.count("'") else '"'
    return quote + "".join(_encode_character(character, quote) for character in text) + quote


def _build_field_items(model: BaseModel) -> tuple[Code, ...]:
    fields = build_written_fields(model)
    return tuple(build_value_code(held, f"{name}=") for name, held in fields.items())


def _build_attribute_text(reference: ReadsFields) -> str:
    return "".join(f".{name}" for name in reference.attributes)


def _build_tuple_code(value: tuple[object, ...], prefix: str) -> ValueCode:
    """A tuple of one member needs its trailing comma, which a broken bracket writes and a
    flat one does not, so the one-member form is written as text. Every member of a written
    tuple is a scalar, so that text always fits one line."""
    if not value:
        return f"{prefix}()"
    if len(value) == 1:
        return f"{prefix}({build_flat_text(build_value_code(value[0]))},)"
    return Bracketed(f"{prefix}(", tuple(build_value_code(item) for item in value), ")")


def _build_collection_code(value: _Collection, prefix: str) -> Bracketed:
    opening, closing = _BRACKETS[type(value)]
    return Bracketed(f"{prefix}{opening}", _build_item_codes(value), closing)


def _build_item_codes(value: _Collection) -> tuple[Code, ...]:
    if isinstance(value, dict):
        return tuple(build_value_code(item, _build_key_prefix(key)) for key, item in value.items())
    return tuple(build_value_code(item) for item in value)


def _build_key_prefix(key: object) -> str:
    """The builder refuses a model key, so the code of a key is always one line."""
    return f"{build_flat_text(build_value_code(key))}: "


def _build_literal(value: object) -> str:
    if isinstance(value, str):
        return build_string_literal(value)
    if isinstance(value, float):
        # ruff writes an exponent with no plus sign.
        return repr(value).replace("e+", "e")
    return repr(value)


def _encode_character(character: str, quote: str) -> str:
    if character in ("\\", quote):
        return f"\\{character}"
    return character if character.isprintable() else repr(character)[1:-1]
