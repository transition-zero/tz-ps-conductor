from __future__ import annotations

from enum import Enum
from typing import Final, TypeAlias

from tz_ps_models import NetworkRef

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._layout import Bracketed, Code, Entry, ValueCode
from tz_ps_workflow._names import LOOP_INPUT_NAME, build_output_name
from tz_ps_workflow._references import LoopInput, Output, Var

_Collection: TypeAlias = tuple[object, ...] | list[object] | dict[object, object]

_BRACKETS: Final = {tuple: ("(", ")"), list: ("[", "]"), dict: ("{", "}")}


def build_value_code(value: object, prefix: str = "") -> ValueCode:
    if isinstance(value, Var):
        return f"{prefix}{value.name}"
    if isinstance(value, Output):
        return f"{prefix}{build_output_name(value.step_id)}{_build_attribute_text(value)}"
    if isinstance(value, LoopInput):
        return f"{prefix}{LOOP_INPUT_NAME}"
    if isinstance(value, Enum):
        return f"{prefix}{type(value).__name__}.{value.name}"
    if isinstance(value, AttributeChange):
        changed = (build_value_code(value.value),)
        return Bracketed(f"{prefix}{type(value).__name__}(", changed, ")")
    if isinstance(value, NetworkRef):
        return Bracketed(f"{prefix}NetworkRef(", _build_network_ref_items(value), ")")
    if isinstance(value, tuple | list | dict) and value:
        return _build_collection_code(value, prefix)
    return f"{prefix}{_build_literal(value)}"


def build_string_literal(text: str) -> str:
    """Double quotes unless the text holds more of them than single quotes, as ruff formats."""
    quote = "'" if text.count('"') > text.count("'") else '"'
    return quote + "".join(_encode_character(character, quote) for character in text) + quote


def _build_network_ref_items(network: NetworkRef) -> tuple[Code, ...]:
    """A field that holds its default is left out, as a person writes the call."""
    fields = network.model_dump(exclude_defaults=True)
    return tuple(build_value_code(str(held), f"{name}=") for name, held in fields.items())


def _build_attribute_text(output: Output) -> str:
    return "".join(f".{name}" for name in output.attributes)


def _build_collection_code(value: _Collection, prefix: str) -> Bracketed:
    opening, closing = _BRACKETS[type(value)]
    is_one_tuple = isinstance(value, tuple) and len(value) == 1
    return Bracketed(f"{prefix}{opening}", _build_item_codes(value), closing, is_one_tuple)


def _build_item_codes(value: _Collection) -> tuple[Code, ...]:
    if isinstance(value, dict):
        return tuple(
            Entry(build_value_code(key), build_value_code(item)) for key, item in value.items()
        )
    return tuple(build_value_code(item) for item in value)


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
