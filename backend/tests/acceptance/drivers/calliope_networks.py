from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from tz_ps_calliope.math_yaml import load_calliope_yaml

from tests.support.calliope_files import read_input_by_tech

if TYPE_CHECKING:
    from pathlib import Path

_TRANSMISSION = "transmission"


@dataclass(frozen=True)
class FoundComponent:
    """One component as a driver read it, with its framework-declared metadata and the
    values the framework does not declare."""

    component_type: str
    name: str
    metadata: Mapping[str, Any] = field(default_factory=dict)
    unmapped: Mapping[str, Any] = field(default_factory=dict)


def confirm_transmission_techs(count: int, found: Sequence[FoundComponent]) -> None:
    linking = {
        component.name
        for component in found
        if component.component_type == "Tech"
        and component.metadata.get("base_tech") == _TRANSMISSION
    }
    naming = sorted(
        component.name
        for component in found
        if component.component_type == "TechNode" and component.metadata.get("tech") in linking
    )
    if len(linking) != count or naming:
        raise AssertionError(
            f"expected {count} transmission techs that no tech node names, found "
            f"{sorted(linking)} and the tech nodes {naming}"
        )


def confirm_custom_maths(entries: Sequence[str], found: Sequence[FoundComponent]) -> None:
    held = [component for component in found if component.component_type == "Global"]
    if len(held) != 1:
        raise AssertionError(f"expected one Global, found {[c.name for c in held]}")
    math = load_calliope_yaml(str(held[0].metadata.get("math") or "{}"))
    empty = [entry for entry, content in math.items() if not content]
    if list(math) != list(entries) or empty:
        raise AssertionError(
            f"expected the custom maths {list(entries)}, each with content, found {math}"
        )


def confirm_undeclared_as_in_file(
    path: Path, attribute: str, found: Sequence[FoundComponent]
) -> None:
    expected = {
        ("Tech", tech): value for tech, value in read_input_by_tech(path, attribute).items()
    }
    held = {
        (component.component_type, component.name): component.unmapped[attribute]
        for component in found
        if attribute in component.unmapped
    }
    if not expected or held != expected:
        raise AssertionError(
            f"expected {attribute!r} held as undeclared at {expected}, found {held}"
        )


def confirm_held_by_no_component(attribute: str, found: Sequence[FoundComponent]) -> None:
    holding = [
        (component.component_type, component.name)
        for component in found
        if attribute in component.unmapped or attribute in component.metadata
    ]
    if not found or holding:
        raise AssertionError(
            f"expected no component of {len(found)} to hold {attribute!r}, found {holding}"
        )
