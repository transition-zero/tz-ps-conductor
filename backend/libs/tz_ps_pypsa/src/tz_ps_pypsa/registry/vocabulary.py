"""Registry row semantics: vocabulary enums, typed parsing, default handling.

The registry artefact is a verbatim snapshot of upstream (typos and all);
all interpretation happens here, at the single boundary every consumer
shares. Each raw row is parsed into a typed :class:`Attribute` whose
constructor normalises whitespace and validates the ``type``/``status``
vocabulary — an unknown token raises rather than silently mis-projecting,
so a future framework bump that introduces new vocabulary fails loudly
wherever the registry is consumed.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final

from tz_ps_pypsa.registry.default_fields import DEFAULT_INPUTS, DEFAULT_OUTPUTS

NON_FINITE: Final = ("Infinity", "-Infinity", "NaN")

UNSET: Final = object()
"""Sentinel returned by :func:`parse_default` when a field has no default."""


class FieldType(StrEnum):
    """The registry's ``type`` vocabulary. Exhaustive: an unknown token raises."""

    FLOAT = "float"
    INT = "int"
    BOOLEAN = "boolean"
    STRING = "string"
    STATIC = "static"
    STATIC_OR_SERIES = "static or series"
    STATIC_OR_PIECEWISE_OR_SERIES = "static or piecewise or series"
    SERIES = "series"
    GEOMETRY = "geometry"


class Status(StrEnum):
    """The registry's ``status`` vocabulary. Exhaustive: an unknown token raises."""

    INPUT_REQUIRED = "Input (required)"
    INPUT_OPTIONAL = "Input (optional)"
    OUTPUT = "Output"


# The input tokens whose value may be a scalar or a per-timestep series. From PyPSA
# 1.3.0 an attribute that also accepts a piecewise linear curve reads `static or
# piecewise or series`, and it takes a scalar and a series exactly as `static or
# series` does. Which attributes take a curve is a separate question, answered by
# the registry's `curves` block: every `capital_cost` takes one under the token
# `float`.
SERIES_CAPABLE_TYPES: Final = (
    FieldType.STATIC_OR_SERIES,
    FieldType.STATIC_OR_PIECEWISE_OR_SERIES,
)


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
    def parse_row(cls, row: dict[str, str]) -> Attribute:
        """Parse a raw registry row; whitespace is normalised, vocabulary enforced.

        The ``.strip()`` calls absorb upstream data typos (PyPSA 1.3.0's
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
        return self.status is Status.INPUT_REQUIRED and parse_default(self.default) is UNSET


def find_default_rank(stem: str, attribute: Attribute) -> int | None:
    ranked = (DEFAULT_INPUTS if attribute.is_input else DEFAULT_OUTPUTS).get(stem, ())
    return ranked.index(attribute.name) + 1 if attribute.name in ranked else None


def parse_curve_fields(component: dict[str, Any], attributes: list[Attribute]) -> frozenset[str]:
    """The input fields a caller can write a curve to, for one component type.

    Not simply the declared curve attributes. Two of those name no field. An
    output attribute has no field at all. A multi-port family names the family:
    upstream declares a curve on ``rate``, while Process holds ``rate0`` and
    ``rate1`` and grows the rest per network instance, so every numbered member
    takes the family's curve.

    Both projections read this, so the generated models and the published
    contract cannot disagree about a port family.
    """
    declared = [row["attribute"] for row in component.get("curves") or ()]
    written = {a.name for a in attributes if a.is_input}
    families = {
        family["name"] for family in (component.get("port_expansion") or {}).get("families", ())
    }
    capable: set[str] = set()
    for name in declared:
        if name in written:
            capable.add(name)
        elif name in families:
            capable.update(
                held for held in written if held.startswith(name) and held[len(name) :].isdigit()
            )
    return frozenset(capable)


def parse_curve_capacities(component: dict[str, Any], capable: frozenset[str]) -> dict[str, str]:
    """For each curve on a per-unit axis, the capacity it is scaled by.

    Keyed by every field that takes the curve, so a port family's numbered
    members each carry the entry the family declares.
    """
    scaled: dict[str, str] = {}
    for row in component.get("curves") or ():
        nominal = row.get("scaled_by")
        if nominal is None:
            continue
        for field in _list_members(row["attribute"], capable):
            scaled[field] = nominal
    return scaled


def parse_curve_axes(component: dict[str, Any], capable: frozenset[str]) -> dict[str, str]:
    """For each field that takes a curve, the quantity its breakpoints measure, keyed
    the same way. Not the scaling capacity: a Store's ``marginal_cost`` varies against
    ``p_pu`` and is scaled by ``e_nom``."""
    return {
        field: row["x"]
        for row in component.get("curves") or ()
        for field in _list_members(row["attribute"], capable)
    }


def parse_one_sign_curves(component: dict[str, Any], capable: frozenset[str]) -> frozenset[str]:
    """The fields whose curve may not cross zero, keyed the same way."""
    return frozenset(
        field
        for row in component.get("curves") or ()
        if row.get("one_sign")
        for field in _list_members(row["attribute"], capable)
    )


def parse_nominal_capacities(
    component: dict[str, Any], attributes: list[Attribute]
) -> frozenset[str]:
    """The input fields that size the component: its nominal capacity and the bounds
    on it. Those the registry declares and the component writes."""
    written = {a.name for a in attributes if a.is_input}
    return frozenset(name for name in component.get("nominal_capacities") or () if name in written)


def _list_members(declared: str, capable: frozenset[str]) -> list[str]:
    """The capable fields one declared curve attribute covers.

    A declaration names the family, so ``rate`` covers ``rate0`` and ``rate1``.
    """
    return [
        field
        for field in capable
        if field == declared or (field.startswith(declared) and field[len(declared) :].isdigit())
    ]


def parse_attributes(stem: str, component: dict[str, Any]) -> list[Attribute]:
    """Parse one component's registry rows, with component/field error context."""
    attributes: list[Attribute] = []
    for row in component["attributes"]:
        try:
            attribute = Attribute.parse_row(row)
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


def parse_default(raw: str) -> object:
    """The registry default a raw cell names, or UNSET when it names none."""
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


def parse_unit(raw: str) -> str | None:
    text = raw.strip()
    return None if text in {"", "n/a", "nan"} else text
