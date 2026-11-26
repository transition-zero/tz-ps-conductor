"""The reference questions answered from a stored document, building no ``NetworkModel``.

A backend that stores a network as one document answers both questions by reading the
component bodies the document already holds: a parse into models would cost a hundred times
the scan.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Mapping
from functools import lru_cache
from typing import Any

from tz_ps_models import ComponentKey
from tz_ps_models.parameter import ReferenceStrength
from tz_ps_models.references import (
    ComponentReferenceRule,
    ComponentReferenceRules,
    Referrer,
    UnresolvedReference,
    normalise_type_name,
)

_TYPE = "component_type"
_NAME = "name"


def list_unresolved_references(
    document: Mapping[str, Any], rules: ComponentReferenceRules, strength: ReferenceStrength | None
) -> list[UnresolvedReference]:
    bodies = _list_bodies(document)
    held = {(normalise_type_name(body[_TYPE]), body[_NAME]) for body in bodies}
    return sorted(
        unresolved
        for body in bodies
        for unresolved in _iterate_unresolved_of(body, rules, held, strength)
    )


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


def list_referrers(
    document: Mapping[str, Any], rules: ComponentReferenceRules, target: ComponentKey
) -> list[Referrer]:
    target_key = normalise_type_name(target.component_type)
    return sorted(
        referrer
        for body in _list_bodies(document)
        if (normalise_type_name(body[_TYPE]), body[_NAME]) != (target_key, target.name)
        for referrer in _iterate_referrers_of(body, rules, target.name, target_key)
    )


def _iterate_referrers_of(
    body: Mapping[str, Any], rules: ComponentReferenceRules, name: str, target_key: str
) -> Iterator[Referrer]:
    for attribute, rule, value in _iterate_named_references(body, rules):
        if value != name:
            continue
        if target_key in {normalise_type_name(target) for target in _list_target_types(rule, body)}:
            yield Referrer(rule.referrer_type, body[_NAME], attribute, rule.strength)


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
    for rule in rules.grown:
        if rule.referrer_key != held:
            continue
        for attribute in _list_grown_attributes(body, rule):
            value = body[attribute]
            if isinstance(value, str) and value:
                yield attribute, rule, value


def _list_grown_attributes(body: Mapping[str, Any], rule: ComponentReferenceRule) -> list[str]:
    pattern = _build_pattern(rule.attribute)
    return [attribute for attribute in body if pattern.fullmatch(attribute)]


@lru_cache(maxsize=64)
def _build_pattern(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern)


def _list_target_types(rule: ComponentReferenceRule, body: Mapping[str, Any]) -> tuple[str, ...]:
    if rule.type_from_field is None:
        return rule.target_types
    chosen = body.get(rule.type_from_field)
    return (chosen,) if isinstance(chosen, str) and chosen else ()
