"""Strip the whitespace a component name holds at its start or end, which a component
refuses, before the static pass builds any component from the file."""

from __future__ import annotations

import logging
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

import pandas as pd
from tz_ps_models import ComponentType, NamedModel, NetworkFileWarning
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.parameter import FieldReference, ReferenceKind

from tz_ps_pypsa._constants import FRAMEWORK_NAME

logger = logging.getLogger(__name__)

_CURVE_NAME_LEVEL = "name"


@dataclass(frozen=True)
class NameChanges:
    """One component type's changes, each keyed by the name the file holds.

    ``left_out`` maps a name to the stripped name another component of the type keeps.
    """

    renamed: dict[str, str]
    left_out: dict[str, str]

    @property
    def new_names(self) -> dict[str, str]:
        return {**self.renamed, **self.left_out}


@dataclass(frozen=True)
class _StrippedGroup:
    name: str
    empty: bool
    defaults: pd.DataFrame
    static: pd.DataFrame
    dynamic: dict[str, pd.DataFrame]
    piecewise: dict[str, pd.DataFrame]


def find_name_changes(network_components: Iterable[Any]) -> dict[str, NameChanges]:
    changes: dict[str, NameChanges] = {}
    for group in network_components:
        static = _find_static(group)
        if static is None:
            continue
        found = _find_type_name_changes(static.index)
        if found.new_names:
            changes[group.name] = found
    return changes


def log_name_changes(changes: dict[str, NameChanges]) -> None:
    for component_type, found in changes.items():
        for name, new_name in found.renamed.items():
            logger.warning(
                "%s %r has whitespace at its start or end, so it was imported as %r",
                component_type,
                name,
                new_name,
                extra=NetworkFileWarning.build_log_extra(component_type, new_name),
            )
        for name, kept_name in found.left_out.items():
            logger.warning(
                "%s %r was not imported: without the whitespace at its start or end it is "
                "%r, the name of another %s",
                component_type,
                name,
                kept_name,
                component_type,
                extra=NetworkFileWarning.build_log_extra(component_type, kept_name),
            )


def build_groups_with_stripped_names(
    network_components: tuple[Any, ...], changes: dict[str, NameChanges]
) -> tuple[Any, ...]:
    if not changes:
        return network_components
    builder = _GroupBuilder(changes, _build_declared_by_type())
    return tuple(builder.build_group(group) for group in network_components)


def _find_static(group: Any) -> pd.DataFrame | None:
    """The group's static frame, or None for a group the static pass will refuse or skip.

    This runs before the static pass validates the group, so it must never raise.
    """
    static = getattr(group, "static", None)
    if getattr(group, "empty", True) is not False or not isinstance(
        getattr(group, "name", None), str
    ):
        return None
    return static if isinstance(static, pd.DataFrame) else None


def _find_type_name_changes(names: pd.Index) -> NameChanges:
    by_stripped: dict[str, list[str]] = {}
    for name in names:
        # A name that is all whitespace is the static pass's unnamed row.
        if isinstance(name, str) and name.strip():
            by_stripped.setdefault(name.strip(), []).append(name)
    renamed: dict[str, str] = {}
    left_out: dict[str, str] = {}
    for stripped, names_in_file in by_stripped.items():
        kept = stripped if stripped in names_in_file else names_in_file[0]
        if kept != stripped:
            renamed[kept] = stripped
        left_out.update({name: stripped for name in names_in_file if name != kept})
    return NameChanges(renamed, left_out)


def _build_declared_by_type() -> dict[str, ComponentType]:
    framework = get_framework_or_fallback(FRAMEWORK_NAME)
    return {
        NamedModel.normalise_name(component_type.name, "component type"): component_type
        for component_type in framework.component_types
    }


class _GroupBuilder:
    def __init__(
        self, changes: dict[str, NameChanges], declared_by_type: dict[str, ComponentType]
    ) -> None:
        self._changes = changes
        self._changes_by_normalised_type = {
            _normalise_type_name(component_type): found for component_type, found in changes.items()
        }
        self._declared_by_type = declared_by_type

    def build_group(self, group: Any) -> Any:
        static = _find_static(group)
        if static is None:
            return group
        referencing = self._build_static_with_new_references(group.name, static)
        own = self._changes.get(group.name)
        if own is None and referencing is static:
            return group
        return _build_renamed_group(group, referencing, own or NameChanges({}, {}))

    def _build_static_with_new_references(
        self, component_type: str, static: pd.DataFrame
    ) -> pd.DataFrame:
        declared = self._declared_by_type.get(component_type.lower())
        if declared is None:
            return static
        rewritten = static
        for column in static.columns:
            reference = declared.find_reference(str(column))
            if reference is None or reference.kind is not ReferenceKind.COMPONENT:
                continue
            values = self._list_new_references(static, column, reference)
            if any(_is_changed(new, old) for new, old in zip(values, static[column], strict=True)):
                rewritten = rewritten.copy() if rewritten is static else rewritten
                rewritten[column] = values
        return rewritten

    def _list_new_references(
        self, static: pd.DataFrame, column: Any, reference: FieldReference
    ) -> list[Any]:
        return [
            self._find_new_reference(value, target_types)
            for value, target_types in zip(
                static[column], _list_target_types(static, reference), strict=True
            )
        ]

    def _find_new_reference(self, value: Any, target_types: tuple[str, ...]) -> Any:
        if not isinstance(value, str):
            return value
        for target_type in target_types:
            found = self._changes_by_normalised_type.get(_normalise_type_name(target_type))
            if found is not None and value in found.new_names:
                return found.new_names[value]
        return value


def _normalise_type_name(name: str) -> str:
    """A network matches type names this way, so a reference written `bus` names `Bus`."""
    return name.strip().lower()


def _is_changed(new: Any, old: Any) -> bool:
    return isinstance(old, str) and new != old


def _list_target_types(static: pd.DataFrame, reference: FieldReference) -> list[tuple[str, ...]]:
    if reference.type_from_field is None:
        return [reference.component_types] * len(static)
    if reference.type_from_field not in static.columns:
        return [()] * len(static)
    return [
        (chosen,) if isinstance(chosen, str) else () for chosen in static[reference.type_from_field]
    ]


def _build_renamed_group(group: Any, static: pd.DataFrame, own: NameChanges) -> _StrippedGroup:
    left_out = list(own.left_out)
    return _StrippedGroup(
        name=group.name,
        empty=False,
        defaults=group.defaults,
        static=static.drop(index=left_out).rename(index=own.renamed),
        dynamic={
            attribute: frame.drop(columns=left_out, errors="ignore").rename(columns=own.renamed)
            for attribute, frame in (getattr(group, "dynamic", None) or {}).items()
        },
        piecewise={
            attribute: _build_renamed_curves(frame, left_out, own.renamed)
            for attribute, frame in (getattr(group, "piecewise", None) or {}).items()
        },
    )


def _build_renamed_curves(
    frame: pd.DataFrame, left_out: list[str], renamed: dict[str, str]
) -> pd.DataFrame:
    kept = frame.drop(columns=left_out, level=_CURVE_NAME_LEVEL, errors="ignore")
    return kept.rename(columns=renamed, level=_CURVE_NAME_LEVEL)
