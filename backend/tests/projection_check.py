"""Compares a composer Network against PyPSA's own read of the same file.

Test-side only, and deliberately narrow. It classifies an omission only where the
projection's exclusion is decidable from PyPSA's data rather than from our importer's
logic: exclusions 1, 2, 6 and 7. Exclusions 3, 4 and 5 would mean re-implementing
`_check_non_default`, `classify_types` and `_series_fields_by_type`, and a check that
re-derives the logic it checks passes whenever that logic is consistently wrong. Those
three are guaranteed by unit tests on the mechanisms themselves.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pandas as pd
from tz_ps_models import ComponentModel, Framework
from tz_ps_pypsa.statics import _scalars_equal, _to_python_scalar

# Standard-type tables: exclusion 4, which this check deliberately does not classify.
_TYPE_TABLES = frozenset({"line_types", "transformer_types"})


@dataclass(frozen=True)
class Fallback:
    component_type: str
    name: str


@dataclass(frozen=True)
class Omission:
    exclusion: int
    what: str


@dataclass(frozen=True)
class Finding:
    component_type: str
    name: str
    attribute: str
    detail: str


@dataclass
class ProjectionResult:
    omissions: list[Omission] = field(default_factory=list)
    fallbacks: list[Fallback] = field(default_factory=list)
    unexplained: list[Finding] = field(default_factory=list)
    mismatches: list[Finding] = field(default_factory=list)
    compared: int = 0

    @property
    def ok(self) -> bool:
        return not self.unexplained and not self.mismatches

    @property
    def fallback_types(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for each in self.fallbacks:
            counts[each.component_type] = counts.get(each.component_type, 0) + 1
        return counts

    def describe(self) -> str:
        lines = [f"compared {self.compared} attribute values"]
        for finding in self.unexplained:
            lines.append(
                f"  UNEXPLAINED {finding.component_type}.{finding.name}"
                f".{finding.attribute}: {finding.detail}"
            )
        for finding in self.mismatches:
            lines.append(
                f"  MISMATCH {finding.component_type}.{finding.name}"
                f".{finding.attribute}: {finding.detail}"
            )
        if self.fallback_types:
            lines.append(f"  registry gaps (generic fallbacks): {self.fallback_types}")
        return "\n".join(lines)


def check_projection(source: Any, imported: Any) -> ProjectionResult:
    result = ProjectionResult()
    registered = {each.name for each in Framework.get("pypsa").component_types}
    held = {(c.component_type, c.name): c for c in imported.components}

    for group, component in source.components.items():
        static = component.static
        if not len(static):
            continue
        type_name = component.name
        if group == "sub_networks":
            result.omissions.append(Omission(2, "SubNetwork group is not imported"))
            continue
        if group in _TYPE_TABLES:
            continue
        if type_name not in registered:
            result.omissions.append(Omission(6, f"no series for unregistered type {type_name!r}"))
        outputs = _output_attributes(component)
        defaults = _declared_defaults(component)
        for row_name in static.index:
            _check_component(result, static, type_name, str(row_name), outputs, defaults, held)
    _record_fallbacks(result, held)
    return result


def _output_attributes(component: Any) -> frozenset[str]:
    defaults = getattr(component, "defaults", None)
    if defaults is None or "status" not in getattr(defaults, "columns", []):
        return frozenset()
    return frozenset(defaults.index[defaults["status"] == "Output"])


def _declared_defaults(component: Any) -> dict[str, Any]:
    """PyPSA's own default for each attribute. Read from PyPSA's table rather than
    re-derived: deciding exclusion 3 by re-implementing `_check_non_default` would make
    the check pass whenever that function is consistently wrong."""
    defaults = getattr(component, "defaults", None)
    if defaults is None or "default" not in getattr(defaults, "columns", []):
        return {}
    return dict(defaults["default"])


def _imported_value(component: Any, attribute: str) -> tuple[Any, bool]:
    """The value the import kept for an attribute, and whether it kept one at all.

    Two places, because an attribute the framework does not declare has no field on
    a typed model: the component body for a declared attribute, ``unmapped`` for one
    the framework says nothing about.
    """
    metadata = component.metadata
    if attribute in metadata:
        return metadata[attribute], True
    if attribute in component.unmapped:
        return component.unmapped[attribute], True
    return None, False


def _check_component(
    result: ProjectionResult,
    static: pd.DataFrame,
    type_name: str,
    row_name: str,
    outputs: frozenset[str],
    defaults: dict[str, Any],
    held: dict[tuple[str, str], Any],
) -> None:
    component = held.get((type_name, row_name))
    if component is None:
        if not row_name.strip():
            # A row with no name is skipped on the way in - a component needs one, and
            # the framework writes such a row as its placeholder for "unset".
            result.omissions.append(Omission(9, f"{type_name} row with no name"))
            return
        result.unexplained.append(
            Finding(type_name, row_name, "", "component absent with no exclusion to explain it")
        )
        return
    for attribute in static.columns:
        held_value, present = _imported_value(component, attribute)
        if attribute in outputs:
            if present:
                result.unexplained.append(
                    Finding(type_name, row_name, attribute, "output attribute present")
                )
            continue
        if not present:
            # Absent is only explainable by exclusion 3, which this check does not
            # classify - unless the PyPSA-side value is itself absent.
            _check_absence(result, static, type_name, row_name, attribute, defaults)
            continue
        result.compared += 1
        if not _scalars_equal(static.at[row_name, attribute], held_value):
            result.mismatches.append(
                Finding(
                    type_name,
                    row_name,
                    attribute,
                    f"pypsa {_to_python_scalar(static.at[row_name, attribute])!r} != "
                    f"composer {held_value!r}",
                )
            )


def _check_absence(
    result: ProjectionResult,
    static: pd.DataFrame,
    type_name: str,
    row_name: str,
    attribute: str,
    defaults: dict[str, Any],
) -> None:
    """An attribute absent on the composer side is exclusion 3 when it equals the
    PyPSA default, which this check cannot decide. It records nothing rather than
    guessing - except where the value is one a default could never be, which is what
    NCI-C3 exercises through a constructed pair."""
    value = static.at[row_name, attribute]
    if pd.isna(value):
        return
    if attribute in defaults and _scalars_equal(value, defaults[attribute]):
        return  # exclusion 3, which this check records rather than classifies
    result.unexplained.append(
        Finding(
            type_name,
            row_name,
            attribute,
            f"absent from the composer side, and pypsa holds "
            f"{_to_python_scalar(value)!r} which is not its default",
        )
    )


def _record_fallbacks(result: ProjectionResult, held: dict[tuple[str, str], Any]) -> None:
    """A component that failed typed validation arrives as a plain ComponentModel
    rather than its framework subclass - the ValidationError branch of _add_statics."""
    for (type_name, name), component in held.items():
        if type(component) is ComponentModel:
            result.fallbacks.append(Fallback(type_name, name))
