from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from typing import NamedTuple

from tz_ps_models.component import (
    ComponentKey,
    ComponentModel,
    ComponentReferences,
    ComponentType,
)
from tz_ps_models.framework import Framework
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


class _TypeWalk(NamedTuple):
    """One declared type with the attributes a walk over its components reads."""

    component_type: ComponentType
    references: ComponentReferences


def _build_walks_by_type(declared: Iterable[ComponentType]) -> dict[str, _TypeWalk]:
    return {
        normalise_type_name(component_type.name): _TypeWalk(
            component_type, component_type.build_component_references()
        )
        for component_type in declared
    }


class _HeldReference(NamedTuple):
    attribute: str
    reference: FieldReference
    value: MetadataValue


def _iterate_held_references(
    component: ComponentModel, walk: _TypeWalk
) -> Iterator[_HeldReference]:
    """Each attribute of ``component`` that names another component, with its value.

    A type whose port family grows such an attribute is read attribute by attribute, because
    the name a family grows is not declared. Every other type is read by the names it
    declares.
    """
    if walk.references.has_grown_attributes:
        yield from _iterate_every_attribute(component, walk.component_type)
        return
    for attribute, reference in walk.references.declared:
        value = component.find_metadata_value(attribute)
        if value is not None:
            yield _HeldReference(attribute, reference, value)


def _iterate_every_attribute(
    component: ComponentModel, component_type: ComponentType
) -> Iterator[_HeldReference]:
    for attribute, value in component.metadata.items():
        reference = component_type.find_reference(attribute)
        if reference is not None and reference.kind is ReferenceKind.COMPONENT:
            yield _HeldReference(attribute, reference, value)


def list_referrers(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[Referrer]:
    """Every attribute of ``components`` whose value names ``target``, by the references
    ``declared`` states, sorted. A component of a type ``declared`` does not hold names
    nothing. Type names match lowercased, as a network matches them."""
    by_type = _build_walks_by_type(declared)
    target_type = normalise_type_name(target.component_type)
    return sorted(
        referrer
        for component in components
        if component.component_key != target
        and (held := by_type.get(normalise_type_name(component.component_type))) is not None
        for referrer in _iterate_referrers(component, held, target.name, target_type)
    )


def _iterate_referrers(
    component: ComponentModel, walk: _TypeWalk, name: str, target_type: str
) -> Iterator[Referrer]:
    for attribute, reference, value in _iterate_held_references(component, walk):
        if value != name:
            continue
        if target_type in map(normalise_type_name, _list_target_types(reference, component)):
            yield Referrer(walk.component_type.name, component.name, attribute, reference.strength)


def list_dependents(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType], target: ComponentKey
) -> list[ComponentKey]:
    """Every component of ``components`` that holds a required reference to ``target``, or
    to another such component, sorted by type and name. ``target`` is not one of them."""
    required_by = _build_required_referrers(components, declared)
    found: set[ComponentKey] = set()
    pending = [target]
    while pending:
        key = pending.pop()
        for dependent in required_by.get((normalise_type_name(key.component_type), key.name), []):
            if dependent != target and dependent not in found:
                found.add(dependent)
                pending.append(dependent)
    return sorted(found, key=lambda key: (key.component_type, key.name))


def _build_required_referrers(
    components: Iterable[ComponentModel], declared: Iterable[ComponentType]
) -> dict[tuple[str, str], list[ComponentKey]]:
    by_type = _build_walks_by_type(declared)
    required_by: dict[tuple[str, str], list[ComponentKey]] = {}
    for component in components:
        held = by_type.get(normalise_type_name(component.component_type))
        if held is None:
            continue
        for named in _iterate_required_targets(component, held):
            required_by.setdefault(named, []).append(component.component_key)
    return required_by


def _iterate_required_targets(
    component: ComponentModel, walk: _TypeWalk
) -> Iterator[tuple[str, str]]:
    for _, reference, value in _iterate_held_references(component, walk):
        if not isinstance(value, str) or not value:
            continue
        if reference.strength is not ReferenceStrength.REQUIRED:
            continue
        for target in _list_target_types(reference, component):
            yield normalise_type_name(target), value


def normalise_type_name(name: str) -> str:
    """A stored component names its type in whatever case it was written with, so every
    match of a type name goes through this."""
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


class _ResolvingKeys(NamedTuple):
    """What a reference may name: the components a network holds, and the catalogue entries
    an ``also_catalogue`` reference may name instead."""

    held: set[tuple[str, str]]
    catalogue: set[tuple[str, str]]

    @classmethod
    def read(
        cls,
        components: Iterable[ComponentModel],
        standard_types: Mapping[str, Iterable[str]],
    ) -> _ResolvingKeys:
        return cls(
            {
                (normalise_type_name(component.component_type), component.name)
                for component in components
            },
            {
                (normalise_type_name(type_name), name)
                for type_name, names in standard_types.items()
                for name in names
            },
        )

    def holds_any_target(
        self, reference: FieldReference, value: str, targets: tuple[str, ...]
    ) -> bool:
        return any(
            (normalise_type_name(target), value) in self.held
            or (reference.also_catalogue and (normalise_type_name(target), value) in self.catalogue)
            for target in targets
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
    by_type = _build_walks_by_type(declared)
    keys = _ResolvingKeys.read(held if resolved_by is None else resolved_by, standard_types)
    return sorted(
        unresolved
        for component in held
        if (walk := by_type.get(normalise_type_name(component.component_type))) is not None
        for unresolved in _iterate_unresolved_references(component, walk, keys)
    )


def _iterate_unresolved_references(
    component: ComponentModel, walk: _TypeWalk, keys: _ResolvingKeys
) -> Iterator[UnresolvedReference]:
    for attribute, reference, value in _iterate_held_references(component, walk):
        if not isinstance(value, str) or not value or reference.strength is None:
            continue
        targets = _list_target_types(reference, component)
        if targets and not keys.holds_any_target(reference, value, targets):
            yield UnresolvedReference(
                walk.component_type.name,
                component.name,
                attribute,
                value,
                targets,
                reference.strength,
            )


def _list_target_types(reference: FieldReference, component: ComponentModel) -> tuple[str, ...]:
    if reference.type_from_field is None:
        return reference.component_types
    chosen = component.find_metadata_value(reference.type_from_field)
    return (chosen,) if isinstance(chosen, str) and chosen else ()


class ComponentReferenceRule(NamedTuple):
    """One attribute that can name another component, as a storage backend needs it: no
    framework, no registry, only names.

    ``referrer_key`` and ``target_keys`` are normalised, because a stored component names
    its type in whatever case it was written with. ``referrer_type`` and ``target_types``
    are as the framework declares them, because they go into the answer.
    """

    referrer_type: str
    referrer_key: str
    attribute: str
    target_types: tuple[str, ...]
    target_keys: tuple[str, ...]
    type_from_field: str | None
    also_catalogue: bool
    strength: ReferenceStrength


class ComponentFamilyMatch(NamedTuple):
    """One port family: where it sits in its type's declaration order, the pattern its
    members match, and which rule of ``ComponentReferenceRules.grown`` it carries, or None
    for a family that names no component."""

    referrer_key: str
    position: int
    pattern: str
    rule_index: int | None


class ComponentReferenceRules(NamedTuple):
    """Every attribute of every declared type that can name a component, and the catalogue
    names a value may name instead of a component.

    ``named`` holds the attributes a type declares. ``grown`` holds the port families,
    whose members a backend matches by the pattern rather than by name, because the name a
    family grows is not declared.
    """

    named: tuple[ComponentReferenceRule, ...]
    grown: tuple[ComponentReferenceRule, ...]
    catalogue: frozenset[tuple[str, str]]
    declared: frozenset[tuple[str, str]]
    """Every attribute each type declares, by normalised type name, whether or not it names
    a component: ``ComponentType.find_reference`` answers a declared field before it tries a
    port family, so a pattern must not reach an attribute the type declares."""
    families: tuple[ComponentFamilyMatch, ...]
    """Every port family of every type, in declaration order. A reader takes the first whose
    pattern matches an attribute, whether or not that family names a component, because a
    later family does not answer an attribute an earlier one owns."""

    @property
    def is_empty(self) -> bool:
        return not self.named and not self.grown


def build_component_reference_rules(framework_name: str) -> ComponentReferenceRules:
    """Every attribute the named framework declares that can name a component, and the
    catalogue names a value may name instead.

    A framework nothing registers declares nothing, so it answers no rule, and a stored
    network of that framework is then checked against no reference at all.
    """
    if not Framework.is_registered(framework_name):
        return _build_rules_from_types((), {})
    framework = Framework.get(framework_name)
    return _build_rules_from_types(framework.component_types, build_standard_type_names(framework))


def build_standard_type_names(framework: Framework) -> dict[str, list[str]]:
    """The names of each declared type's catalogue entries, by type name, which an
    ``also_catalogue`` reference may name instead of a component."""
    return {
        component_type.name: [
            standard_type.name
            for standard_type in framework.list_standard_types(component_type.name)
        ]
        for component_type in framework.component_types
    }


def _build_rules_from_types(
    declared: Iterable[ComponentType], standard_types: Mapping[str, Iterable[str]]
) -> ComponentReferenceRules:
    """A reference with no strength is left out, because no caller asks about one. A port
    family is kept whether or not it names a component: a reader takes the first family
    whose pattern matches an attribute, and a family that names nothing leaves that
    attribute unchecked.
    """
    held = list(declared)
    grown: list[ComponentReferenceRule] = []
    families: list[ComponentFamilyMatch] = []
    for component_type in held:
        for position, family in enumerate(component_type.port_families):
            rule = _build_rule(component_type, family.pattern, family.references)
            if rule is not None:
                grown.append(rule)
            families.append(
                ComponentFamilyMatch(
                    normalise_type_name(component_type.name),
                    position,
                    family.pattern,
                    None if rule is None else len(grown) - 1,
                )
            )
    return ComponentReferenceRules(
        tuple(rule for component_type in held for rule in _iterate_declared_rules(component_type)),
        tuple(grown),
        frozenset(
            (normalise_type_name(type_name), name)
            for type_name, names in standard_types.items()
            for name in names
        ),
        frozenset(
            (normalise_type_name(component_type.name), parameter_type.name)
            for component_type in held
            for parameter_type in component_type.parameter_types
        ),
        tuple(families),
    )


def _iterate_declared_rules(component_type: ComponentType) -> Iterator[ComponentReferenceRule]:
    # The same declarations the model layer's own walk reads, so no backend can check a
    # reference that walk does not.
    for attribute, reference in component_type.build_component_references().declared:
        rule = _build_rule(component_type, attribute, reference)
        if rule is not None:
            yield rule


def _build_rule(
    component_type: ComponentType, attribute: str, reference: FieldReference | None
) -> ComponentReferenceRule | None:
    if (
        reference is None
        or reference.kind is not ReferenceKind.COMPONENT
        or reference.strength is None
    ):
        return None
    return ComponentReferenceRule(
        component_type.name,
        normalise_type_name(component_type.name),
        attribute,
        reference.component_types,
        tuple(normalise_type_name(target) for target in reference.component_types),
        reference.type_from_field,
        reference.also_catalogue,
        reference.strength,
    )
