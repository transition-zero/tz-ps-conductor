"""The reference questions answered from a stored document, building no ``NetworkModel``.

A backend that stores a network as one document answers both questions by reading the
component bodies the document already holds.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterator, Mapping
from functools import lru_cache
from typing import Any

from tz_ps_models.component import NOT_ATTRIBUTES, ComponentKey
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import (
    ComponentReferenceRule,
    ComponentReferenceRules,
    UnresolvedReference,
    build_component_reference_rules,
    normalise_type_name,
)

_TYPE = "component_type"
_NAME = "name"
_FRAMEWORK_NAME = "framework_name"


def list_unresolved_references(
    document: Mapping[str, Any], strength: ReferenceStrength | None
) -> list[UnresolvedReference]:
    rules = build_component_reference_rules(str(document.get(_FRAMEWORK_NAME, "")))
    if rules.is_empty:
        return []
    bodies = _list_bodies(document)
    held = {(normalise_type_name(body[_TYPE]), body[_NAME]) for body in bodies}
    return sorted(
        unresolved
        for body in bodies
        for unresolved in _iterate_unresolved_of(body, rules, held, strength)
    )


def list_held_component_keys(
    document: Mapping[str, Any], keys: Collection[ComponentKey]
) -> list[ComponentKey]:
    """Which of ``keys`` the document's components hold, in the document's own order. The
    type is matched as the model matches it, so a body stored as ``bus`` answers a key
    naming ``Bus``."""
    wanted = {(normalise_type_name(key.component_type), key.name) for key in keys}
    if not wanted:
        return []
    return [
        ComponentKey(component_type=body[_TYPE], name=body[_NAME])
        for body in _list_bodies(document)
        if (normalise_type_name(body[_TYPE]), body[_NAME]) in wanted
    ]


def _iterate_unresolved_of(
    body: Mapping[str, Any],
    rules: ComponentReferenceRules,
    held: set[tuple[str, str]],
    strength: ReferenceStrength | None,
) -> Iterator[UnresolvedReference]:
    for attribute, rule, value in _iterate_named_references(body, rules):
        if strength is not None and rule.strength is not strength:
            continue
        targets = _list_target_types(rule, body)
        if not targets:
            continue
        if any(
            (normalise_type_name(target), value) in held
            or (rule.also_catalogue and (normalise_type_name(target), value) in rules.catalogue)
            for target in targets
        ):
            continue
        yield UnresolvedReference(
            rule.referrer_type, body[_NAME], attribute, value, targets, rule.strength
        )


def _list_bodies(document: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return [
        body
        for body in document.get("components", ())
        if isinstance(body, Mapping) and _TYPE in body and _NAME in body
    ]


def _iterate_named_references(
    body: Mapping[str, Any], rules: ComponentReferenceRules
) -> Iterator[tuple[str, ComponentReferenceRule, str]]:
    """Each attribute of one body that can name a component, with the rule that covers it
    and the value it holds."""
    held = normalise_type_name(body[_TYPE])
    for rule in rules.named:
        if rule.referrer_key != held:
            continue
        value = body.get(rule.attribute)
        if isinstance(value, str) and value:
            yield rule.attribute, rule, value
    for attribute, rule in _iterate_grown_attributes(body, rules, held):
        value = body[attribute]
        if isinstance(value, str) and value:
            yield attribute, rule, value


def _iterate_grown_attributes(
    body: Mapping[str, Any], rules: ComponentReferenceRules, held: str
) -> Iterator[tuple[str, ComponentReferenceRule]]:
    """Each attribute of ``body`` that a port family of its type grows, with that family's
    rule.

    The first family whose pattern matches owns the attribute, whether or not it names a
    component, and an attribute the type declares is grown by none:
    ``ComponentType.find_reference`` answers the declared field first, then the first
    matching family, then that family's own reference. A body also holds the component's
    identity, which a broad enough pattern would match, and the model layer reads a
    component's metadata, which holds no identity.
    """
    families = sorted(
        (family.position, family) for family in rules.families if family.referrer_key == held
    )
    if not families:
        return
    for attribute in body:
        if attribute in NOT_ATTRIBUTES or (held, attribute) in rules.declared:
            continue
        for _, family in families:
            if _build_pattern(family.pattern).fullmatch(attribute):
                if family.rule_index is not None:
                    yield attribute, rules.grown[family.rule_index]
                break


@lru_cache(maxsize=64)
def _build_pattern(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern)


def _list_target_types(rule: ComponentReferenceRule, body: Mapping[str, Any]) -> tuple[str, ...]:
    if rule.type_from_field is None:
        return rule.target_types
    if rule.type_from_field in NOT_ATTRIBUTES:
        # A stored body holds the identity, where the metadata the model layer reads holds
        # none, so a rule naming an identity field chooses no type there either.
        return ()
    chosen = body.get(rule.type_from_field)
    return (chosen,) if isinstance(chosen, str) and chosen else ()
