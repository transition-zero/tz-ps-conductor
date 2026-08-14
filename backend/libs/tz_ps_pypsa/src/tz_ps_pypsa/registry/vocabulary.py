"""Registry semantics: vocabulary enums, typed parsing, defaults, port expansion.

The registry artefact is a verbatim snapshot of upstream (typos and all);
all interpretation happens here, at the single boundary every consumer
shares. Each raw row is parsed into a typed :class:`Attribute` whose
constructor normalises whitespace and validates the ``type``/``status``
vocabulary — an unknown token raises rather than silently mis-projecting,
so a future framework bump that introduces new vocabulary fails loudly
wherever the registry is consumed.

Moved from ``ci_scripts/generate_openapi_components.py`` so that the
OpenAPI projection, the Pydantic model generator and (in time) runtime
registry validation interpret rows identically.
"""

from __future__ import annotations

from collections.abc import Container
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final

NON_FINITE: Final = ("Infinity", "-Infinity", "NaN")

UNSET: Final = object()
"""Sentinel returned by :func:`interpret_default` when a field has no default."""


class FieldType(StrEnum):
    """The registry's ``type`` vocabulary. Exhaustive: an unknown token raises."""

    FLOAT = "float"
    INT = "int"
    BOOLEAN = "boolean"
    STRING = "string"
    STATIC = "static"
    STATIC_OR_SERIES = "static or series"
    SERIES = "series"
    GEOMETRY = "geometry"


class Status(StrEnum):
    """The registry's ``status`` vocabulary. Exhaustive: an unknown token raises."""

    INPUT_REQUIRED = "Input (required)"
    INPUT_OPTIONAL = "Input (optional)"
    OUTPUT = "Output"


@dataclass(frozen=True)
class Attribute:
    """One registry attribute row, normalised and vocabulary-checked."""

    name: str
    type: FieldType
    unit: str
    default: str
    description: str
    status: Status

    @classmethod
    def from_row(cls, row: dict[str, str]) -> Attribute:
        """Parse a raw registry row; whitespace is normalised, vocabulary enforced.

        The ``.strip()`` calls absorb upstream data typos (PyPSA 1.2.4's
        transformers.csv has ``' Input (required)'`` on ``model``); an
        unrecognised type or status raises ``ValueError``.
        """
        return cls(
            name=row["attribute"].strip(),
            type=FieldType(row["type"].strip()),
            unit=row["unit"],
            default=row["default"],
            description=row["description"],
            status=Status(row["status"].strip()),
        )

    @property
    def is_input(self) -> bool:
        """Whether this attribute is writable (projected into Input schemas)."""
        return self.status is not Status.OUTPUT

    @property
    def is_required_input(self) -> bool:
        """Whether a write must supply this attribute.

        PyPSA's ``Input (required)`` status is optimisation guidance, not an
        API constraint: fields like ``Line.r`` (required, default ``0``) and
        ``Transformer.model`` (required, default ``"t"``) are omittable in
        PyPSA itself — ``n.add`` fills the default. Only a required status
        with **no** registry default is a genuine write-time requirement
        (e.g. ``name``, ``Generator.bus``).
        """
        return self.status is Status.INPUT_REQUIRED and interpret_default(self.default) is UNSET


def parse_attributes(stem: str, component: dict[str, Any]) -> list[Attribute]:
    """Parse one component's registry rows, with component/field error context."""
    attributes: list[Attribute] = []
    for row in component["attributes"]:
        try:
            attribute = Attribute.from_row(row)
        except KeyError as error:
            raise ValueError(
                f"{stem}.{row.get('attribute', '?')}: registry row is missing column {error}."
            ) from error
        except ValueError as error:
            raise ValueError(
                f"{stem}.{row.get('attribute', '?')}: unrecognised registry vocabulary "
                f"({error}); extend FieldType/Status if PyPSA has added a token."
            ) from error
        if attribute.is_input and attribute.type is FieldType.SERIES:
            raise ValueError(
                f"{stem}.{attribute.name}: series-typed Input attribute -- these are "
                "never projected; an Input series field needs an explicit decision."
            )
        attributes.append(attribute)
    return attributes


@dataclass(frozen=True)
class PortFamily:
    """One group of attribute names PyPSA expands per network instance.

    ``name`` is the family (``bus``); ``base`` is the declared attribute every
    member clones (``bus1``), so ``bus2`` carries ``bus1``'s type and default.
    """

    name: str
    base: str
    is_input: bool

    @classmethod
    def from_registry(cls, entry: dict[str, Any]) -> PortFamily:
        return cls(name=entry["name"], base=entry["base"], is_input=entry["input"])


@dataclass(frozen=True)
class PortExpansion:
    """A component type's port families and the numbering their names take.

    Both write projections ask this the same two questions, so the answers live
    here: which families a projection admits, and what a matching name looks
    like. Duplicating either is how the two drift apart.
    """

    port_pattern: str
    families: tuple[PortFamily, ...]

    @classmethod
    def from_registry(cls, block: dict[str, Any] | None) -> PortExpansion | None:
        """Parse a component's ``port_expansion``; None when it cannot grow ports."""
        if block is None:
            return None
        return cls(
            port_pattern=block["port_pattern"],
            families=tuple(PortFamily.from_registry(entry) for entry in block["families"]),
        )

    def admitted(self, declared_names: Container[str]) -> tuple[PortFamily, ...]:
        """The families a write projection admits, given the names it declares.

        An output family is skipped, so the expansion is never more permissive
        than the attribute it expands; a family whose base is undeclared expands
        nothing.
        """
        return tuple(f for f in self.families if f.is_input and f.base in declared_names)

    def pattern_for(self, family: PortFamily) -> str:
        """An anchored regex matching one family's expanded names."""
        return f"^{family.name}{self.port_pattern}$"

    def alternation_pattern(self, families: tuple[PortFamily, ...]) -> str:
        """One anchored regex matching any of ``families``, capturing the family.

        Longest name first only matters if one family name is another plus
        digits - `bus` beside `bus1` would make `bus12` ambiguous. The pattern is
        anchored, so ordinary prefixes resolve by backtracking either way.
        """
        names = sorted((family.name for family in families), key=len, reverse=True)
        return f"^(?P<family>{'|'.join(names)}){self.port_pattern}$"


def interpret_default(raw: str) -> object:
    """Interpret a raw registry default value; returns UNSET when none applies."""
    text = raw.strip()
    if text in {"", "n/a", "None"}:
        return UNSET
    lowered = text.lower()
    if lowered in {"inf", "infinity"}:
        return "Infinity"
    if lowered in {"-inf", "-infinity"}:
        return "-Infinity"
    if lowered == "nan":
        return "NaN"
    if text in {"True", "False"}:
        return text == "True"
    try:
        return int(text)
    except ValueError:
        pass
    try:
        return float(text)
    except ValueError:
        return text
