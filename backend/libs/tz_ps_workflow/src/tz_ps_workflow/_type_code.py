from __future__ import annotations

import types
from collections.abc import Iterator
from typing import Final, Union, get_args, get_origin

from tz_ps_workflow._modules import find_public_module, is_importable
from tz_ps_workflow._types import build_type_text
from tz_ps_workflow.errors import UnsupportedLoopTypeError

_UNION_ORIGINS: Final = frozenset({Union, types.UnionType})
_NONE_TYPES: Final = (None, type(None))
# Longer, ``    loop_input: T,`` or ``    | NextPass[T]`` passes 100 columns, and ruff splits T.
_LONGEST_LOOP_TYPE: Final = 83


def validate_writable_type(annotation: object, place: str) -> None:
    """The generated module can name a class it can import, ``None``, and generics and unions
    of these, such as ``tuple[str, ...]`` or ``Network | None``."""
    if not _is_writable(annotation):
        raise UnsupportedLoopTypeError(
            f"{place} names {build_type_text(annotation)} in its pass function, and the "
            "generated module cannot name that type"
        )
    length = len(build_annotation_code(annotation))
    if length > _LONGEST_LOOP_TYPE:
        raise UnsupportedLoopTypeError(
            f"{place} names a type whose name takes {length} characters in its pass function, "
            f"and the generated pass function holds {_LONGEST_LOOP_TYPE} at most"
        )


def build_annotation_code(annotation: object) -> str:
    if annotation in _NONE_TYPES:
        return "None"
    if annotation is Ellipsis:
        return "..."
    origin = get_origin(annotation)
    arguments = [build_annotation_code(argument) for argument in get_args(annotation)]
    if origin in _UNION_ORIGINS:
        return " | ".join(arguments)
    if origin is not None:
        return f"{build_annotation_code(origin)}[{', '.join(arguments)}]"
    return getattr(annotation, "__name__", str(annotation))


def iterate_annotation_imports(annotation: object) -> Iterator[tuple[str, str]]:
    for argument in get_args(annotation):
        yield from iterate_annotation_imports(argument)
    origin = get_origin(annotation)
    if origin in _UNION_ORIGINS:
        return
    if origin is not None:
        yield from iterate_annotation_imports(origin)
    elif isinstance(annotation, type) and annotation is not type(None):
        module = find_public_module(annotation)
        if module is not None and module != "builtins":
            yield module, annotation.__name__


def _is_writable(annotation: object) -> bool:
    if annotation in _NONE_TYPES or annotation is Ellipsis:
        return True
    origin = get_origin(annotation)
    if origin is not None and origin not in _UNION_ORIGINS and not _is_writable(origin):
        return False
    if origin is not None:
        return all(_is_writable(argument) for argument in get_args(annotation))
    return isinstance(annotation, type) and is_importable(annotation)
