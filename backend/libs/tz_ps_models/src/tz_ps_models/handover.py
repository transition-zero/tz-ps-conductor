"""A handover is one network in the object store, as two objects: a JSON document that
holds everything except the long series, and a parquet table that holds the series.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from pydantic import GetCoreSchemaHandler
from pydantic_core import core_schema

_SEPARATOR = "/"

_RELATIVE_SEGMENTS = frozenset((".", ".."))

_OTHER_PLATFORM_SEPARATOR = "\\"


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
        return core_schema.no_info_after_validator_function(cls, core_schema.str_schema())


def _refuse_an_unusable_key(key: str) -> None:
    if not key:
        raise ValueError("an object key may not be empty")
    if _OTHER_PLATFORM_SEPARATOR in key:
        raise ValueError(f"object key {key!r} may not contain a backslash")
    if key.startswith(_SEPARATOR) or key.endswith(_SEPARATOR):
        raise ValueError(f"object key {key!r} may not start or end with {_SEPARATOR!r}")
    _refuse_an_unusable_segment(key)


def _refuse_an_unusable_segment(key: str) -> None:
    segments = key.split(_SEPARATOR)
    if "" in segments:
        raise ValueError(f"object key {key!r} has an empty segment")
    if _RELATIVE_SEGMENTS.intersection(segments):
        raise ValueError(f"object key {key!r} reads as a relative path rather than as a key")


@dataclass(frozen=True)
class HandoverNetworkLocation:
    network_document: ObjectKey
    series_table: ObjectKey
