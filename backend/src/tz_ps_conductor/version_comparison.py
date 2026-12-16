from __future__ import annotations

import json
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from tz_ps_models import (
    CustomConstraint,
    DerivedValue,
    HeldSeries,
    NetworkDocument,
    NetworkRecord,
    ValueKind,
    document_without_results,
)
from tz_ps_models.series_table import SeriesItem
from tz_ps_models.snapshot_weightings import (
    SnapshotWeightings,
    build_full_snapshot_weightings,
    list_declared_weighting_names,
    normalise_snapshot_weightings,
)

from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings

_IDENTITY_KEYS = frozenset({"name", "component_type"})
_SUMMARISED_VALUES = 5


@dataclass(frozen=True)
class FieldChange:
    field: str
    from_value: Any
    """None where the attribute is unset, so the framework's default applies."""

    to_value: Any


@dataclass(frozen=True)
class ComparedComponent:
    name: str
    body: Mapping[str, Any]
    """The attributes it sets, a curve as a mapping of breakpoint to value, as a
    component read shows them; no series."""


@dataclass(frozen=True)
class ChangedComponent:
    name: str
    fields: tuple[FieldChange, ...]


@dataclass(frozen=True)
class ComponentTypeComparison:
    added: tuple[ComparedComponent, ...]
    removed: tuple[ComparedComponent, ...]
    changed: tuple[ChangedComponent, ...]


@dataclass(frozen=True)
class ComparedSeries:
    item: SeriesItem
    length: int


@dataclass(frozen=True)
class ChangedSeries:
    item: SeriesItem
    from_length: int
    to_length: int


@dataclass(frozen=True)
class SeriesComparison:
    added: tuple[ComparedSeries, ...]
    removed: tuple[ComparedSeries, ...]
    changed: tuple[ChangedSeries, ...]
    shared: frozenset[SeriesItem] = field(default_factory=frozenset, compare=False)
    """Selection metadata. Only added, removed and changed series describe differences."""


@dataclass(frozen=True)
class ChangedConstraint:
    name: str
    fields: tuple[FieldChange, ...]


@dataclass(frozen=True)
class ConstraintComparison:
    added: tuple[CustomConstraint, ...]
    removed: tuple[CustomConstraint, ...]
    changed: tuple[ChangedConstraint, ...]


@dataclass(frozen=True)
class ChangedDerivedValue:
    name: str
    fields: tuple[FieldChange, ...]


@dataclass(frozen=True)
class DerivedValueComparison:
    added: tuple[DerivedValue, ...]
    removed: tuple[DerivedValue, ...]
    changed: tuple[ChangedDerivedValue, ...]


@dataclass(frozen=True)
class WeightingValue:
    value: float
    snapshots: int


@dataclass(frozen=True)
class WeightingSummary:
    values: tuple[WeightingValue, ...]
    """The distinct values, most common first, at most five."""

    other_snapshots: int
    """The snapshots holding a value ``values`` leaves out."""


@dataclass(frozen=True)
class ComparedWeighting:
    name: str
    changed: bool
    """Whether a snapshot both versions hold has a different value in each, which the
    summaries may not show."""

    from_summary: WeightingSummary
    to_summary: WeightingSummary


@dataclass(frozen=True)
class SnapshotWeightingsComparison:
    weightings: tuple[ComparedWeighting, ...]
    """Every name either version's framework declares, or either version holds."""

    @property
    def changed(self) -> bool:
        return any(weighting.changed for weighting in self.weightings)


@dataclass(frozen=True)
class VersionComparison:
    from_record: NetworkRecord
    to_record: NetworkRecord
    components: Mapping[str, ComponentTypeComparison]
    """By url token, holding only the types that differ. A type the framework does not
    declare has no url token and is left out, as the series index leaves it out."""

    series: SeriesComparison
    constraints: ConstraintComparison
    """Matched by name, so a renamed constraint is one removed and one added, and a
    change of order alone is no difference."""

    derived_values: DerivedValueComparison
    """Matched by name, as the constraints are."""

    snapshot_weightings: SnapshotWeightingsComparison

    @property
    def has_changed_timesteps(self) -> bool:
        return self.from_record.timesteps != self.to_record.timesteps

    @property
    def has_changed_description(self) -> bool:
        return self.from_record.description != self.to_record.description


_BodiesByType = dict[str, dict[str, dict[str, Any]]]
"""Url token, then component name, then the attributes it sets."""


def build_version_comparison(before: NetworkDocument, after: NetworkDocument) -> VersionComparison:
    """Read off the two stored documents alone, so no number held apart from them is
    read. A renamed component is one removed and one added. Each version is read through
    its own framework, since a save may change it."""
    before_spellings = ComponentTypeSpellings.build_for_framework(before.record.framework_name)
    after_spellings = ComponentTypeSpellings.build_for_framework(after.record.framework_name)
    return VersionComparison(
        from_record=before.record,
        to_record=after.record,
        components=_compare_components(
            _build_component_bodies(before.document, before_spellings),
            _build_component_bodies(after.document, after_spellings),
        ),
        series=_compare_series(
            _build_series_lengths(before.series, before_spellings),
            _build_series_lengths(after.series, after_spellings),
        ),
        constraints=_compare_constraints(before.record.constraints, after.record.constraints),
        derived_values=_build_derived_value_comparison(
            before.record.derived_values, after.record.derived_values
        ),
        snapshot_weightings=_build_snapshot_weightings_comparison(before, after),
    )


def _build_full_weightings(stored: NetworkDocument) -> SnapshotWeightings:
    """A version saved before snapshot weightings holds none, so it weighs each snapshot 1."""
    held = normalise_snapshot_weightings(stored.document.get("snapshot_weightings"))
    declared = list_declared_weighting_names(stored.record.framework_name, held)
    return build_full_snapshot_weightings(held, declared, len(stored.record.timesteps))


def _build_snapshot_weightings_comparison(
    before: NetworkDocument, after: NetworkDocument
) -> SnapshotWeightingsComparison:
    before_held = _build_full_weightings(before)
    after_held = _build_full_weightings(after)
    names = [*before_held, *(name for name in after_held if name not in before_held)]
    return SnapshotWeightingsComparison(
        tuple(
            ComparedWeighting(
                name=name,
                changed=_has_changed_at_a_kept_snapshot(
                    _build_values_by_label(before, before_held.get(name)),
                    _build_values_by_label(after, after_held.get(name)),
                ),
                from_summary=build_weighting_summary(before_held.get(name, ())),
                to_summary=build_weighting_summary(after_held.get(name, ())),
            )
            for name in names
        )
    )


def _build_values_by_label(
    stored: NetworkDocument, values: tuple[float, ...] | None
) -> dict[str, float] | None:
    if values is None:
        return None
    return dict(zip(stored.record.timesteps, values, strict=True))


def _has_changed_at_a_kept_snapshot(
    before: Mapping[str, float] | None, after: Mapping[str, float] | None
) -> bool:
    """Compared by label, so a change to the axis alone changes no weighting."""
    if before is None or after is None:
        return before is not after
    return any(before[label] != value for label, value in after.items() if label in before)


def build_weighting_summary(values: Sequence[float]) -> WeightingSummary:
    counted = Counter(values).most_common()
    listed = counted[:_SUMMARISED_VALUES]
    return WeightingSummary(
        values=tuple(WeightingValue(value, snapshots) for value, snapshots in listed),
        other_snapshots=sum(snapshots for _, snapshots in counted[_SUMMARISED_VALUES:]),
    )


def _build_component_bodies(
    document: Mapping[str, Any], spellings: ComponentTypeSpellings
) -> _BodiesByType:
    inputs = document_without_results(document)
    bodies: _BodiesByType = {}
    for component in inputs.get("components", []):
        token = _find_url_token(spellings, component.get("component_type", ""))
        if token is not None:
            bodies.setdefault(token, {})[str(component["name"])] = {
                attribute: value
                for attribute, value in component.items()
                if attribute not in _IDENTITY_KEYS and value is not None
            }
    for parameter in inputs.get("parameters", []):
        _set_explicit_value(bodies, parameter, spellings)
    return bodies


def _set_explicit_value(
    bodies: _BodiesByType,
    parameter: Mapping[str, Any],
    spellings: ComponentTypeSpellings,
) -> None:
    """A constant and a curve are held as parameters rather than in the component's
    body, but are values of its attributes as a series is not."""
    kind = parameter.get("value_kind")
    if kind not in (ValueKind.CONSTANT, ValueKind.CURVE):
        return
    token = _find_url_token(spellings, parameter.get("component_type", ""))
    body = bodies.get(token or "", {}).get(str(parameter["component_name"]))
    if body is None:
        return
    values = parameter.get("values") or [None]
    body[parameter["attribute"]] = (
        {str(x): value for x, value in zip(parameter.get("x_values") or [], values, strict=False)}
        if kind == ValueKind.CURVE
        else values[0]
    )


def _build_series_lengths(
    held: Iterable[HeldSeries], spellings: ComponentTypeSpellings
) -> dict[SeriesItem, int]:
    lengths: dict[SeriesItem, int] = {}
    for (component_type, component_name, attribute), length in held:
        token = _find_url_token(spellings, component_type)
        if token is not None:
            lengths[SeriesItem(token, attribute, component_name)] = length
    return lengths


def _find_url_token(spellings: ComponentTypeSpellings, type_name: str) -> str | None:
    declared = spellings.find_declared_type(type_name) if type_name.strip() else None
    return None if declared is None else declared.url_token


def _compare_components(
    before: _BodiesByType, after: _BodiesByType
) -> dict[str, ComponentTypeComparison]:
    compared = {
        token: _compare_one_type(before.get(token, {}), after.get(token, {}))
        for token in sorted(before.keys() | after.keys())
    }
    return {
        token: comparison
        for token, comparison in compared.items()
        if comparison.added or comparison.removed or comparison.changed
    }


def _compare_one_type(
    before: Mapping[str, Mapping[str, Any]], after: Mapping[str, Mapping[str, Any]]
) -> ComponentTypeComparison:
    changed = (
        ChangedComponent(name, _compare_fields(before[name], after[name]))
        for name in sorted(before.keys() & after.keys())
    )
    return ComponentTypeComparison(
        added=tuple(
            ComparedComponent(name, after[name]) for name in sorted(after.keys() - before.keys())
        ),
        removed=tuple(
            ComparedComponent(name, before[name]) for name in sorted(before.keys() - after.keys())
        ),
        changed=tuple(component for component in changed if component.fields),
    )


def _compare_fields(before: Mapping[str, Any], after: Mapping[str, Any]) -> tuple[FieldChange, ...]:
    return tuple(
        FieldChange(field, before.get(field), after.get(field))
        for field in sorted({*before, *after})
        if not _is_same_json_value(before.get(field), after.get(field))
    )


def _is_same_json_value(first: Any, second: Any) -> bool:
    """Compared as JSON text: Python's ``==`` takes ``true`` for ``1`` and never finds a
    float NaN equal to itself."""
    return json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)


def _compare_series(
    before: Mapping[SeriesItem, int], after: Mapping[SeriesItem, int]
) -> SeriesComparison:
    def _ordered(items: Iterable[SeriesItem]) -> list[SeriesItem]:
        return sorted(items, key=lambda item: (item.url_token, item.component_name, item.attribute))

    shared = before.keys() & after.keys()
    return SeriesComparison(
        shared=frozenset(shared),
        added=tuple(
            ComparedSeries(item, after[item]) for item in _ordered(after.keys() - before.keys())
        ),
        removed=tuple(
            ComparedSeries(item, before[item]) for item in _ordered(before.keys() - after.keys())
        ),
        changed=tuple(
            ChangedSeries(item, before[item], after[item])
            for item in _ordered(shared)
            if before[item] != after[item]
        ),
    )


def _compare_constraints(
    before: Iterable[CustomConstraint], after: Iterable[CustomConstraint]
) -> ConstraintComparison:
    added, removed, changed = _build_comparison_by_name(before, after)
    return ConstraintComparison(
        added, removed, tuple(ChangedConstraint(name, fields) for name, fields in changed)
    )


def _build_derived_value_comparison(
    before: Iterable[DerivedValue], after: Iterable[DerivedValue]
) -> DerivedValueComparison:
    added, removed, changed = _build_comparison_by_name(before, after)
    return DerivedValueComparison(
        added, removed, tuple(ChangedDerivedValue(name, fields) for name, fields in changed)
    )


def _build_comparison_by_name[Named: CustomConstraint | DerivedValue](
    before: Iterable[Named], after: Iterable[Named]
) -> tuple[tuple[Named, ...], tuple[Named, ...], list[tuple[str, tuple[FieldChange, ...]]]]:
    before_by_name = {held.name: held for held in before}
    after_by_name = {held.name: held for held in after}
    changed = [
        (
            name,
            _compare_fields(
                before_by_name[name].model_dump(exclude={"name"}),
                after_by_name[name].model_dump(exclude={"name"}),
            ),
        )
        for name in sorted(before_by_name.keys() & after_by_name.keys())
    ]
    return (
        tuple(after_by_name[name] for name in sorted(after_by_name.keys() - before_by_name.keys())),
        tuple(
            before_by_name[name] for name in sorted(before_by_name.keys() - after_by_name.keys())
        ),
        [(name, fields) for name, fields in changed if fields],
    )
