from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import NamedTuple, TypeAlias

from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType
from tz_ps_models.parameter import FieldReference, ReferenceKind, ReferenceStrength
from tz_ps_models.values import MetadataValue


class IncomingReference(NamedTuple):
    component_type: str
    field: str
    pattern: str | None


class Referrer(NamedTuple):
    component_type: str
    name: str
    attribute: str
    strength: ReferenceStrength | None

    @property
    def location(self) -> str:
        return f"{self.component_type}.{self.name}.{self.attribute}"


def list_incoming_references(
    target: ComponentType, declared: Iterable[ComponentType]
) -> list[IncomingReference]:
    """In url token order, then each type's fields in declared order before its port
    families. A field whose target type another field chooses (a Shape's ``idx``) can
    name a component of any type, so it is listed for every type."""
    return [
        incoming
        for referrer in sorted(declared, key=lambda component_type: component_type.url_token)
        for incoming in _iterate_incoming_references(referrer, target.name)
    ]


def _iterate_incoming_references(
    referrer: ComponentType, target_name: str
) -> Iterator[IncomingReference]:
    for field in referrer.parameter_types:
        if _can_name_type(field.references, target_name):
            yield IncomingReference(referrer.name, field.name, pattern=None)
    for family in referrer.port_families:
        if _can_name_type(family.references, target_name):
            yield IncomingReference(referrer.name, family.name, pattern=family.pattern)


def _can_name_type(reference: FieldReference | None, type_name: str) -> bool:
    if reference is None or reference.kind is not ReferenceKind.COMPONENT:
        return False
    return reference.type_from_field is not None or type_name in reference.component_types


_Target: TypeAlias = tuple[str, str]
"""A lowercased type name and a component name."""


class _ReferringAttribute(NamedTuple):
    component: ComponentKey
    referrer: Referrer


@dataclass(frozen=True)
class ReferenceIndex:
    """What each component's references name, read once, so a question about many targets
    costs one pass over the components. Type names match lowercased, as a network matches
    them."""

    _referring: Mapping[_Target, Sequence[_ReferringAttribute]]
    _required_by: Mapping[_Target, Sequence[ComponentKey]]

    def list_referrers(self, target: ComponentKey) -> list[Referrer]:
        """Every attribute of another component whose value names ``target``, sorted."""
        return sorted(
            referring.referrer
            for referring in self._referring.get(_build_target(target), ())
            if referring.component != target
        )

    def list_dependents(self, target: ComponentKey) -> list[ComponentKey]:
        """Every component that holds a required reference to ``target``, or to another
        such component, sorted by type and name. ``target`` is not one of them."""
        found: set[ComponentKey] = set()
        pending = [target]
        while pending:
            for dependent in self._required_by.get(_build_target(pending.pop()), ()):
                if dependent != target and dependent not in found:
                    found.add(dependent)
                    pending.append(dependent)
        return sorted(found, key=lambda key: (key.component_type, key.name))


def build_reference_index(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType]
) -> ReferenceIndex:
    """By the references ``declared`` states. A component of a type ``declared`` does not
    hold names nothing."""
    typed = list(_iterate_typed_components(components, declared))
    return ReferenceIndex(_build_referring(typed), _build_required_by(typed))


def list_referrers(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[Referrer]:
    """As ``ReferenceIndex.list_referrers``, for one target. Builds only the map it reads."""
    typed = _iterate_typed_components(components, declared)
    return ReferenceIndex(_build_referring(typed, target.name), {}).list_referrers(target)


def list_dependents(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[ComponentKey]:
    """As ``ReferenceIndex.list_dependents``, for one target. Builds only the map it reads."""
    typed = _iterate_typed_components(components, declared)
    return ReferenceIndex({}, _build_required_by(typed)).list_dependents(target)


def _build_referring(
    typed: Iterable[tuple[ComponentModel, ComponentType]], named: str | None = None
) -> dict[_Target, list[_ReferringAttribute]]:
    """``named`` keeps only the values that name it, which one target's read needs alone."""
    referring: dict[_Target, list[_ReferringAttribute]] = {}
    for component, component_type in typed:
        values = component.metadata
        found = _iterate_named_targets(component.name, component_type, values, named)
        for target, referrer in found:
            attribute = _ReferringAttribute(component.component_key, referrer)
            referring.setdefault(target, []).append(attribute)
    return referring


def _build_required_by(
    typed: Iterable[tuple[ComponentModel, ComponentType]],
) -> dict[_Target, list[ComponentKey]]:
    required_by: dict[_Target, list[ComponentKey]] = {}
    for component, component_type in typed:
        for target in _iterate_required_targets(component_type, component.metadata):
            required_by.setdefault(target, []).append(component.component_key)
    return required_by


def _build_target(key: ComponentKey) -> _Target:
    return _normalise_type_name(key.component_type), key.name


def _iterate_typed_components(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType]
) -> Iterator[tuple[ComponentModel, ComponentType]]:
    by_type = {
        _normalise_type_name(component_type.name): component_type for component_type in declared
    }
    for component in components:
        component_type = by_type.get(_normalise_type_name(component.component_type))
        if component_type is not None:
            yield component, component_type


def _iterate_named_targets(
    name: str,
    component_type: ComponentType,
    values: dict[str, MetadataValue],
    named: str | None = None,
) -> Iterator[tuple[_Target, Referrer]]:
    """A value is compared with ``named`` before its reference is looked up, which is the
    costly step."""
    for attribute, value in values.items():
        if not isinstance(value, str) or (named is not None and value != named):
            continue
        reference = component_type.find_reference(attribute)
        if reference is None or reference.kind is not ReferenceKind.COMPONENT:
            continue
        referrer = Referrer(component_type.name, name, attribute, reference.strength)
        for target_type in _build_named_types(reference, values):
            yield (target_type, value), referrer


def _build_named_types(reference: FieldReference, values: dict[str, MetadataValue]) -> set[str]:
    if reference.type_from_field is None:
        return {_normalise_type_name(target) for target in reference.component_types}
    chosen = values.get(reference.type_from_field)
    return {_normalise_type_name(chosen)} if isinstance(chosen, str) else set()


def _iterate_required_targets(
    component_type: ComponentType, values: dict[str, MetadataValue]
) -> Iterator[_Target]:
    for attribute, value in values.items():
        if not isinstance(value, str) or not value:
            continue
        reference = component_type.find_reference(attribute)
        if (
            reference is None
            or reference.kind is not ReferenceKind.COMPONENT
            or reference.strength is not ReferenceStrength.REQUIRED
        ):
            continue
        for target in _list_target_types(reference, values):
            yield _normalise_type_name(target), value


def _normalise_type_name(name: str) -> str:
    return name.strip().lower()


class UnresolvedReference(NamedTuple):
    component_type: str
    name: str
    attribute: str
    value: str
    target_types: tuple[str, ...]
    strength: ReferenceStrength

    @property
    def location(self) -> str:
        return f"{self.component_type}.{self.name}.{self.attribute}"

    @property
    def message(self) -> str:
        return (
            f"names {' or '.join(self.target_types)} {self.value!r}, "
            "which the network does not hold"
        )


def list_unresolved_references(
    components: Iterable[ComponentModel],
    declared: Iterable[ComponentType],
    standard_types: Mapping[str, Iterable[str]],
) -> list[UnresolvedReference]:
    """Every attribute of ``components`` whose reference, by the references ``declared``
    states, names no component of ``components``, sorted. ``standard_types`` holds the
    names of each type's catalogue entries, by type name, which an ``also_catalogue``
    reference may name instead. A reference with no strength and an empty value are not
    checked."""
    held = list(components)
    by_type = {
        _normalise_type_name(component_type.name): component_type for component_type in declared
    }
    keys = {(_normalise_type_name(component.component_type), component.name) for component in held}
    catalogue = {
        (_normalise_type_name(type_name), name)
        for type_name, names in standard_types.items()
        for name in names
    }
    return sorted(
        unresolved
        for component in held
        if (component_type := by_type.get(_normalise_type_name(component.component_type)))
        for unresolved in _iterate_unresolved_references(component, component_type, keys, catalogue)
    )


def _iterate_unresolved_references(
    component: ComponentModel,
    component_type: ComponentType,
    keys: set[tuple[str, str]],
    catalogue: set[tuple[str, str]],
) -> Iterator[UnresolvedReference]:
    values = component.metadata
    for attribute, value in values.items():
        if not isinstance(value, str) or not value:
            continue
        reference = component_type.find_reference(attribute)
        if (
            reference is None
            or reference.kind is not ReferenceKind.COMPONENT
            or reference.strength is None
        ):
            continue
        targets = _list_target_types(reference, values)
        named = [(_normalise_type_name(target), value) for target in targets]
        if named and not any(
            key in keys or (reference.also_catalogue and key in catalogue) for key in named
        ):
            yield UnresolvedReference(
                component_type.name,
                component.name,
                attribute,
                value,
                targets,
                reference.strength,
            )


def _list_target_types(
    reference: FieldReference, values: dict[str, MetadataValue]
) -> tuple[str, ...]:
    if reference.type_from_field is None:
        return reference.component_types
    chosen = values.get(reference.type_from_field)
    return (chosen,) if isinstance(chosen, str) and chosen else ()
