"""The name of one object in an object store."""

from __future__ import annotations

from typing import Any

from pydantic import GetCoreSchemaHandler
from pydantic_core import core_schema

from tz_ps_models.errors import InvalidObjectKeyError

_SEPARATOR = "/"

_RELATIVE_SEGMENTS = frozenset((".", ".."))

_OTHER_PLATFORM_SEPARATOR = "\\"

# A colon makes a key absolute on Windows, where a join then discards the store root.
_DRIVE_MARKER = ":"


class ObjectKey(str):
    """Not a filesystem path: only an object store adapter may turn one into a path."""

    __slots__ = ()

    def __new__(cls, key: str) -> ObjectKey:
        _refuse_an_unusable_key(key)
        return super().__new__(cls, key)

    @classmethod
    def __get_pydantic_core_schema__(
        cls, source: Any, handler: GetCoreSchemaHandler
    ) -> core_schema.CoreSchema:
        # Without this pydantic builds no schema for a str subclass at all, and every
        # model that holds one fails to define.
        # strict, because a lax str schema decodes bytes and the constructor cannot.
        return core_schema.no_info_after_validator_function(
            cls, core_schema.str_schema(strict=True)
        )


def _refuse_an_unusable_key(key: str) -> None:
    if not key:
        raise InvalidObjectKeyError("an object key may not be empty")
    if _OTHER_PLATFORM_SEPARATOR in key:
        raise InvalidObjectKeyError(f"object key {key!r} may not contain a backslash")
    if _DRIVE_MARKER in key:
        raise InvalidObjectKeyError(f"object key {key!r} may not contain a colon")
    if key.startswith(_SEPARATOR) or key.endswith(_SEPARATOR):
        raise InvalidObjectKeyError(f"object key {key!r} may not start or end with {_SEPARATOR!r}")
    _refuse_an_unusable_segment(key)


def _refuse_an_unusable_segment(key: str) -> None:
    segments = key.split(_SEPARATOR)
    if "" in segments:
        raise InvalidObjectKeyError(f"object key {key!r} has an empty segment")
    if _RELATIVE_SEGMENTS.intersection(segments):
        raise InvalidObjectKeyError(
            f"object key {key!r} reads as a relative path rather than as a key"
        )
