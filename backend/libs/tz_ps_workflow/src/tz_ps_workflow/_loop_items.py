from __future__ import annotations

from typing import Final, get_args, get_origin

from tz_ps_workflow._type_code import LONGEST_ANNOTATION, build_annotation_code
from tz_ps_workflow._types import build_type_text, is_single_value_type
from tz_ps_workflow.errors import UnsupportedLoopItemsError

_SEQUENCE_ORIGINS: Final = frozenset({list, tuple})

_RULE: Final = (
    "and a loop over a list reads a list or a tuple of one type, which is a NetworkRef, bool, "
    "int, float, str or an Enum that a step module defines"
)


def build_item_type(items_type: object, place: str) -> object:
    """The type of one item of the sequence that the loop's ``items`` reads."""
    item_type = _find_item_type(items_type)
    if item_type is None:
        raise UnsupportedLoopItemsError(f"{place} reads {build_type_text(items_type)}, {_RULE}")
    _validate_annotation_length(item_type, place)
    return item_type


def _find_item_type(items_type: object) -> object | None:
    if get_origin(items_type) not in _SEQUENCE_ORIGINS:
        return None
    arguments = {argument for argument in get_args(items_type) if argument is not Ellipsis}
    item_type = arguments.pop() if len(arguments) == 1 else None
    return item_type if is_single_value_type(item_type) else None


def _validate_annotation_length(item_type: object, place: str) -> None:
    length = len(build_annotation_code(item_type))
    if length > LONGEST_ANNOTATION:
        raise UnsupportedLoopItemsError(
            f"{place} reads an item type whose name takes {length} characters, and the "
            f"generated pass function holds {LONGEST_ANNOTATION} at most"
        )
