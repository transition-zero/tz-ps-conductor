from __future__ import annotations

from collections.abc import Iterable, Iterator
from typing import NamedTuple

from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType
from tz_ps_models.parameter import FieldReference, ReferenceKind, ReferenceStrength


class IncomingReference(NamedTuple):
    component_type: str
    field: str
    port_family: bool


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
            yield IncomingReference(referrer.name, field.name, port_family=False)
    for family in referrer.port_families:
        if _can_name_type(family.references, target_name):
            yield IncomingReference(referrer.name, family.name, port_family=True)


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


def _normalise_type_name(name: str) -> str:
    return name.strip().lower()
