from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Final, NamedTuple

_NAME: Final = re.compile(r"[^\W\d_]\w*")
_KEY: Final = re.compile(r"[^\[\],=\s]+")
_BRACKETED: Final = re.compile(r"(?P<family>[^\[\]]+)\[(?P<body>[^\[\]]+)\]")


class MemberName(NamedTuple):
    family: str
    coordinates: tuple[tuple[str, str], ...]
    """Each dimension and the key of its label, in the order written."""


def find_member_name(name: str) -> MemberName | None:
    """The parts of a name written ``family[dimension=key,...]``, which is the form a port
    family of Calliope has too, so a caller must check the dimensions before it reads the
    name as a member. None for any other name, and for one that names a dimension twice."""
    matched = _BRACKETED.fullmatch(name)
    if matched is None or not _NAME.fullmatch(matched["family"]):
        return None
    coordinates: dict[str, str] = {}
    for pair in matched["body"].split(","):
        dimension, separator, key = pair.partition("=")
        if not separator or dimension in coordinates:
            return None
        if not _NAME.fullmatch(dimension) or not _KEY.fullmatch(key):
            return None
        coordinates[dimension] = key
    return MemberName(matched["family"], tuple(coordinates.items()))


def build_member_name(family: str, coordinates: Mapping[str, str]) -> str:
    """One spelling for one member: the dimensions in alphabetical order. Checks nothing, so
    a caller that takes the parts from outside reads the name back with
    ``find_member_name``."""
    pairs = ",".join(f"{dimension}={key}" for dimension, key in sorted(coordinates.items()))
    return f"{family}[{pairs}]"
