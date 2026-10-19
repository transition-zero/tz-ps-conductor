"""Calliope's indexed values held as one attribute each, named ``family[dimension=label,...]``.

The name is the whole of what export needs, so the grammar is closed: a label may not
hold ``[``, ``]``, ``,``, ``=`` or whitespace, and the dimensions are written in one
canonical order, so one value has one spelling.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Final

from tz_ps_calliope.registry import load_registry

DIMENSION: Final = re.compile(r"[^\W\d_]\w*")
LABEL: Final = re.compile(r"[^\[\],=\s]+")

_BRACKETED: Final = re.compile(r"(?P<family>[^\[\]]*)\[(?P<body>[^\[\]]*)\]")


class AttributeNameError(ValueError):
    pass


@dataclass(frozen=True)
class AttributeName:
    family: str
    dimensions: tuple[tuple[str, str], ...]
    """As written, which may not be the canonical order."""

    @property
    def dimension_names(self) -> frozenset[str]:
        return frozenset(dimension for dimension, _ in self.dimensions)

    @property
    def is_bracketed(self) -> bool:
        return bool(self.dimensions)

    @property
    def is_canonical(self) -> bool:
        written = [dimension for dimension, _ in self.dimensions]
        return written == sort_dimensions(written)

    def spell(self) -> str:
        return build_attribute_name(self.family, dict(self.dimensions))


def parse_attribute_name(name: str) -> AttributeName:
    """A name holding no bracket is unbracketed and is not checked here."""
    if "[" not in name and "]" not in name:
        return AttributeName(name, ())
    matched = _BRACKETED.fullmatch(name)
    if matched is None:
        raise AttributeNameError(f"{name!r} is not family[dimension=label,...]")
    family = matched.group("family")
    if not DIMENSION.fullmatch(family):
        raise AttributeNameError(f"{family!r} is not a family name")
    body = matched.group("body")
    if not body:
        raise AttributeNameError(f"{name!r} has empty brackets")
    return AttributeName(family, _parse_dimensions(name, body))


def _parse_dimensions(name: str, body: str) -> tuple[tuple[str, str], ...]:
    dimensions: list[tuple[str, str]] = []
    for item in body.split(","):
        dimension, label = _parse_item(name, item)
        if any(dimension == seen for seen, _ in dimensions):
            raise AttributeNameError(f"{name!r} repeats the dimension {dimension!r}")
        dimensions.append((dimension, label))
    return tuple(dimensions)


def _parse_item(name: str, item: str) -> tuple[str, str]:
    dimension, separator, label = item.partition("=")
    if not separator:
        raise AttributeNameError(f"{name!r} holds {item!r}, which is not dimension=label")
    if not dimension:
        raise AttributeNameError(f"{name!r} has an empty dimension")
    if not DIMENSION.fullmatch(dimension):
        raise AttributeNameError(f"{name!r} names {dimension!r}, which is not a dimension name")
    validate_label(label, dimension)
    return dimension, label


def validate_label(label: str, dimension: str = "") -> None:
    where = f"the label for {dimension!r}" if dimension else "the label"
    if not label:
        raise AttributeNameError(f"{where} is an empty label")
    if "=" in label:
        raise AttributeNameError(f"{where} {label!r} has '=' in the label")
    if any(character.isspace() for character in label):
        raise AttributeNameError(f"{where} {label!r} has whitespace in the label")
    if not LABEL.fullmatch(label):
        raise AttributeNameError(f"{where} {label!r} may not hold '[', ']' or ','")


def sort_dimensions(names: Iterable[str]) -> list[str]:
    """Calliope's base dimensions in the order its base maths declares them, then any
    other (a custom maths dimension) in alphabetical order. Needs no Global, so a name's
    canonical spelling does not change when custom maths is added."""
    base = load_registry().math_files["base"].dimensions
    position = {dimension: index for index, dimension in enumerate(base)}
    return sorted(names, key=lambda name: (position.get(name, len(base)), name))


def build_attribute_name(family: str, labels: Mapping[str, str]) -> str:
    if not labels:
        return family
    ordered = sort_dimensions(labels)
    return f"{family}[{','.join(f'{dimension}={labels[dimension]}' for dimension in ordered)}]"
