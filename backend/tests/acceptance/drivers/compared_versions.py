from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tests.acceptance.drivers.interfaces import ComparedChange, DerivedValueChange, SeriesKey

Timesteps = tuple[int, str, str]
"""The count of snapshots, then the first and the last label, ``""`` for none."""

FieldChanges = tuple[tuple[str, object, object], ...]


@dataclass(frozen=True)
class ComparedVersions:
    """A comparison of two versions, built by each driver from what its protocol answers.
    Components are keyed by component type and name."""

    added: frozenset[tuple[str, str]]
    removed: frozenset[tuple[str, str]]
    changed: Mapping[tuple[str, str], FieldChanges]
    series_added: Mapping[SeriesKey, int]
    series_removed: Mapping[SeriesKey, int]
    series_changed: Mapping[SeriesKey, tuple[int, int]]
    timesteps_changed: bool
    timesteps: tuple[Timesteps, Timesteps]
    description_changed: bool
    description: tuple[str, str]
    constraints_added: frozenset[str]
    constraints_removed: frozenset[str]
    constraints_changed: Mapping[str, FieldChanges]
    derived_values_added: frozenset[str]
    derived_values_removed: frozenset[str]
    derived_values_changed: Mapping[str, FieldChanges]
    counts: tuple[int, int, int]

    def confirm_component(self, component_type: str, name: str, change: ComparedChange) -> None:
        listed = self.added if change == "added" else self.removed
        if (component_type, name) not in listed:
            raise AssertionError(
                f"expected {component_type} {name!r} {change}, found {sorted(listed)} {change}"
            )

    def confirm_changed(
        self, component_type: str, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        found = self.changed.get((component_type, name))
        if found != tuple(fields):
            raise AssertionError(
                f"expected {component_type} {name!r} changed in {list(fields)}, found {found}"
            )

    def confirm_counts(self, added: int, removed: int, changed: int) -> None:
        if self.counts != (added, removed, changed):
            raise AssertionError(
                f"expected {added} added, {removed} removed and {changed} changed, found "
                f"{self.counts}"
            )

    def confirm_series(self, key: SeriesKey, change: ComparedChange, length: int) -> None:
        listed = self.series_added if change == "added" else self.series_removed
        if listed.get(key) != length:
            raise AssertionError(
                f"expected the series {key} {change} with {length} values, found {dict(listed)}"
            )

    def confirm_series_changed(self, key: SeriesKey, before: int, after: int) -> None:
        if self.series_changed.get(key) != (before, after):
            raise AssertionError(
                f"expected the series {key} changed from {before} to {after} values, found "
                f"{dict(self.series_changed)}"
            )

    def confirm_timesteps(self, before: Timesteps, after: Timesteps) -> None:
        if (self.timesteps_changed, self.timesteps) != (True, (before, after)):
            raise AssertionError(
                f"expected the snapshots changed from {before} to {after}, found "
                f"changed={self.timesteps_changed} {self.timesteps}"
            )

    def confirm_description(self, before: str, after: str) -> None:
        if (self.description_changed, self.description) != (True, (before, after)):
            raise AssertionError(
                f"expected the description changed from {before!r} to {after!r}, found "
                f"changed={self.description_changed} {self.description}"
            )

    def confirm_no_difference(self) -> None:
        differences = {
            "added": sorted(self.added),
            "removed": sorted(self.removed),
            "changed": dict(self.changed),
            "series added": dict(self.series_added),
            "series removed": dict(self.series_removed),
            "series changed": dict(self.series_changed),
            "snapshots": self.timesteps_changed,
            "description": self.description_changed,
            "constraints added": sorted(self.constraints_added),
            "constraints removed": sorted(self.constraints_removed),
            "constraints changed": dict(self.constraints_changed),
            "derived values added": sorted(self.derived_values_added),
            "derived values removed": sorted(self.derived_values_removed),
            "derived values changed": dict(self.derived_values_changed),
        }
        found = {name: value for name, value in differences.items() if value}
        if found:
            raise AssertionError(f"expected no difference, found {found}")

    def confirm_derived_value(self, name: str, change: DerivedValueChange) -> None:
        _confirm_named(
            "derived value",
            name,
            change,
            (self.derived_values_added, self.derived_values_removed, self.derived_values_changed),
        )

    def confirm_derived_value_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        _confirm_named_changed("derived value", name, fields, self.derived_values_changed)

    def confirm_constraint(self, name: str, change: DerivedValueChange) -> None:
        _confirm_named(
            "constraint",
            name,
            change,
            (self.constraints_added, self.constraints_removed, self.constraints_changed),
        )

    def confirm_constraint_changed(
        self, name: str, fields: Sequence[tuple[str, object, object]]
    ) -> None:
        _confirm_named_changed("constraint", name, fields, self.constraints_changed)


def _confirm_named(
    noun: str,
    name: str,
    change: DerivedValueChange,
    compared: tuple[frozenset[str], frozenset[str], Mapping[str, FieldChanges]],
) -> None:
    added, removed, changed = compared
    listed = {"added": added, "removed": removed, "changed": frozenset(changed)}
    found = [held for held, names in listed.items() if name in names]
    expected = [] if change == "unchanged" else [change]
    if found != expected:
        raise AssertionError(
            f"expected {noun} {name!r} {change}, found it in {found or 'none'} of "
            f"{ {held: sorted(names) for held, names in listed.items()} }"
        )


def _confirm_named_changed(
    noun: str,
    name: str,
    fields: Sequence[tuple[str, object, object]],
    changed: Mapping[str, FieldChanges],
) -> None:
    found = changed.get(name)
    if found != tuple(fields):
        raise AssertionError(f"expected {noun} {name!r} changed in {list(fields)}, found {found}")


def summarise_timesteps(labels: Sequence[str]) -> Timesteps:
    return (len(labels), labels[0], labels[-1]) if labels else (0, "", "")
