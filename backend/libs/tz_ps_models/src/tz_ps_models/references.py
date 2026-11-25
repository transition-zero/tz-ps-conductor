from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from typing import NamedTuple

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


def list_referrers(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[Referrer]:
    """Every attribute of ``components`` whose value names ``target``, by the references
    ``declared`` states, sorted. A component of a type ``declared`` does not hold names
    nothing. Type names match lowercased, as a network matches them."""
    by_type = {
        _normalise_type_name(component_type.name): component_type for component_type in declared
    }
    target_type = _normalise_type_name(target.component_type)
    return sorted(
        referrer
        for component in components
        if component.component_key != target
        and (component_type := by_type.get(_normalise_type_name(component.component_type)))
        for referrer in _iterate_referrers(component, component_type, target.name, target_type)
    )


def _iterate_referrers(
    component: ComponentModel, component_type: ComponentType, name: str, target_type: str
) -> Iterator[Referrer]:
    held = component.metadata
    for attribute, value in held.items():
        if value != name:
            continue
        reference = component_type.find_reference(attribute)
        if reference is None or reference.kind is not ReferenceKind.COMPONENT:
            continue
        if reference.type_from_field is not None:
            chosen = held.get(reference.type_from_field)
            names_type = isinstance(chosen, str) and _normalise_type_name(chosen) == target_type
        else:
            names_type = target_type in map(_normalise_type_name, reference.component_types)
        if names_type:
            yield Referrer(component_type.name, component.name, attribute, reference.strength)


def list_dependents(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[ComponentKey]:
    """Every component of ``components`` that holds a required reference to ``target``, or
    to another such component, sorted by type and name. ``target`` is not one of them."""
    held = list(components)
    by_type = {
        _normalise_type_name(component_type.name): component_type for component_type in declared
    }
    required_by: dict[tuple[str, str], list[ComponentKey]] = {}
    for component in held:
        component_type = by_type.get(_normalise_type_name(component.component_type))
        if component_type is None:
            continue
        for named in _iterate_required_targets(component, component_type):
            required_by.setdefault(named, []).append(component.component_key)
    found: set[ComponentKey] = set()
    pending = [target]
    while pending:
        key = pending.pop()
        for dependent in required_by.get((_normalise_type_name(key.component_type), key.name), []):
            if dependent != target and dependent not in found:
                found.add(dependent)
                pending.append(dependent)
    return sorted(found, key=lambda key: (key.component_type, key.name))


def _iterate_required_targets(
    component: ComponentModel, component_type: ComponentType
) -> Iterator[tuple[str, str]]:
    values = component.metadata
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
    *,
    resolved_by: Iterable[ComponentModel] | None = None,
) -> list[UnresolvedReference]:
    """Every attribute of ``components`` whose reference, by the references ``declared``
    states, names no component of ``resolved_by``, sorted. ``resolved_by`` defaults to
    ``components``, and a caller reading part of a network passes the whole of it, so that
    a reference to a component it left out still resolves. ``standard_types`` holds the
    names of each type's catalogue entries, by type name, which an ``also_catalogue``
    reference may name instead. A reference with no strength and an empty value are not
    checked."""
    held = list(components)
    by_type = {
        _normalise_type_name(component_type.name): component_type for component_type in declared
    }
    keys = {
        (_normalise_type_name(component.component_type), component.name)
        for component in (held if resolved_by is None else resolved_by)
    }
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
