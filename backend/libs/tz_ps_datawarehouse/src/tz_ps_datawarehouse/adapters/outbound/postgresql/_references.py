"""The reference questions answered in SQL, over the value rows of one version.

Each query reads the rows through ``_lineage.build_rows_in_version_query``, as every read of
a version's rows must, and answers only the references that name nothing: the anti-join
stays in the database, so a network of 20,000 components sends back an empty answer rather
than 20,000 rows.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Sequence
from typing import Any, NamedTuple

from sqlalchemy import Boolean, Integer, Select, Text, column, func, literal_column, select, values
from tz_ps_models import ComponentKey, ComponentReferenceRule, ComponentReferenceRules
from tz_ps_models.parameter import ReferenceStrength

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import (
    COMPONENTS,
    VALUES,
    Lineage,
    build_rows_in_version_query,
)

FORCE_CUSTOM_PLAN = "SET LOCAL plan_cache_mode = force_custom_plan"
"""Every reference query runs under this.

PostgreSQL plans a prepared statement for its own values five times and then builds one
generic plan for any values. The generic plan for this anti-join is 20 to 30 times slower:
I measured 35 ms for the first five executions and 767 ms to 1012 ms after them. A custom
plan holds it at 25 ms. The alternative, writing the values into the statement, would put a
caller's component name into SQL text.
"""


class RuleRow(NamedTuple):
    """One rule as the query's own table holds it: one row for each type the attribute may
    name, so the join needs no array."""

    rule_index: int
    referrer_key: str
    attribute: str
    target_key: str
    also_catalogue: bool


def iterate_rule_rows(rules: Iterable[ComponentReferenceRule]) -> Iterator[RuleRow]:
    for rule_index, rule in enumerate(rules):
        for target_key in rule.target_keys:
            yield RuleRow(
                rule_index, rule.referrer_key, rule.attribute, target_key, rule.also_catalogue
            )


def list_rules_with_a_chosen_type(
    rules: ComponentReferenceRules,
) -> list[ComponentReferenceRule]:
    """The rules whose target type comes from another field of the same component, such as a
    Shape's ``idx``. No SQL here answers them."""
    return [rule for rule in (*rules.named, *rules.grown) if rule.type_from_field is not None]


def build_named_unresolved_query(
    lineage: Lineage,
    rows: Sequence[RuleRow],
    catalogue: frozenset[tuple[str, str]],
    strength: ReferenceStrength | None,
    rules: Sequence[ComponentReferenceRule],
) -> Select[Any]:
    """The attributes a type declares, matched by name."""
    held = _build_rule_table(rows, "named_rules")
    in_values = _build_values_in_version(lineage)
    return _build_unresolved_query(
        lineage,
        in_values,
        held,
        in_values.c.attribute == held.c.attribute,
        catalogue,
        _list_wanted_indexes(rules, strength),
    )


def build_grown_unresolved_query(
    lineage: Lineage,
    rows: Sequence[RuleRow],
    catalogue: frozenset[tuple[str, str]],
    strength: ReferenceStrength | None,
    rules: Sequence[ComponentReferenceRule],
) -> Select[Any]:
    """The attributes a port family grows, matched by the family's pattern, because the name
    it grows is not declared."""
    held = _build_rule_table(rows, "grown_rules")
    in_values = _build_values_in_version(lineage)
    return _build_unresolved_query(
        lineage,
        in_values,
        held,
        in_values.c.attribute.op("~")(held.c.attribute),
        catalogue,
        _list_wanted_indexes(rules, strength),
    )


def build_referrers_query(
    lineage: Lineage, rows: Sequence[RuleRow], target: ComponentKey, pattern_indexes: frozenset[int]
) -> Select[Any]:
    """Every attribute whose value names ``target``, by any rule that can name its type."""
    held = _build_rule_table(rows, "referrer_rules")
    in_values = _build_values_in_version(lineage)
    matches_name = in_values.c.attribute == held.c.attribute
    if pattern_indexes:
        matches_name = matches_name | (
            held.c.rule_index.in_(sorted(pattern_indexes))
            & in_values.c.attribute.op("~")(held.c.attribute)
        )
    return (
        select(
            in_values.c.component_type,
            in_values.c.component_name,
            in_values.c.attribute,
            held.c.rule_index,
        )
        .join(held, _build_referrer_condition(in_values, held) & matches_name)
        .where(in_values.c.text_value == target.name)
        .where(held.c.target_key == func.lower(target.component_type))
        .where(
            ~(
                (func.lower(in_values.c.component_type) == func.lower(target.component_type))
                & (in_values.c.component_name == target.name)
            )
        )
        .distinct()
    )


def build_chosen_type_unresolved_query(
    lineage: Lineage, rule: ComponentReferenceRule, catalogue: frozenset[tuple[str, str]]
) -> Select[Any]:
    """One rule whose target type comes from another field of the same component, such as a
    Shape's ``idx``, which names a component of the type its ``component`` field holds.

    The companion field is another value row of the same component, so the query joins the
    version's value rows to themselves. A component that holds no companion value is not
    checked, as the model layer does not check it.
    """
    in_values = _build_values_in_version(lineage)
    companion = _build_values_in_version(lineage).alias("chosen_type")
    in_components = build_rows_in_version_query(COMPONENTS, lineage).subquery(
        "components_in_version"
    )
    chosen_key = func.lower(companion.c.text_value)
    names_a_component = (
        select(literal_column("1"))
        .select_from(in_components)
        .where(
            func.lower(in_components.c.component_type) == chosen_key,
            in_components.c.name == in_values.c.text_value,
        )
        .exists()
    )
    statement = (
        select(
            in_values.c.component_type,
            in_values.c.component_name,
            in_values.c.attribute,
            in_values.c.text_value,
            companion.c.text_value.label("chosen_type"),
        )
        .join(
            companion,
            (companion.c.component_type == in_values.c.component_type)
            & (companion.c.component_name == in_values.c.component_name)
            & (companion.c.attribute == rule.type_from_field),
        )
        .where(func.lower(in_values.c.component_type) == rule.referrer_key)
        .where(in_values.c.attribute == rule.attribute)
        .where(~names_a_component)
    )
    if rule.also_catalogue and catalogue:
        entries = values(
            column("entry_type", Text), column("entry_name", Text), name="catalogue_entries"
        ).data(sorted(catalogue))
        names_an_entry = (
            select(literal_column("1"))
            .select_from(entries)
            .where(
                entries.c.entry_type == chosen_key,
                entries.c.entry_name == in_values.c.text_value,
            )
            .exists()
        )
        statement = statement.where(~names_an_entry)
    return statement.distinct()


def build_chosen_type_referrers_query(
    lineage: Lineage, rule: ComponentReferenceRule, target: ComponentKey
) -> Select[Any]:
    """``build_chosen_type_unresolved_query``'s rule, asked which components name
    ``target``."""
    in_values = _build_values_in_version(lineage)
    companion = _build_values_in_version(lineage).alias("chosen_type")
    return (
        select(in_values.c.component_name, in_values.c.attribute)
        .join(
            companion,
            (companion.c.component_type == in_values.c.component_type)
            & (companion.c.component_name == in_values.c.component_name)
            & (companion.c.attribute == rule.type_from_field),
        )
        .where(func.lower(in_values.c.component_type) == rule.referrer_key)
        .where(in_values.c.attribute == rule.attribute)
        .where(in_values.c.text_value == target.name)
        .where(func.lower(companion.c.text_value) == func.lower(target.component_type))
        .where(
            ~(
                (func.lower(in_values.c.component_type) == func.lower(target.component_type))
                & (in_values.c.component_name == target.name)
            )
        )
        .distinct()
    )


def _build_unresolved_query(
    lineage: Lineage,
    in_values: Any,
    held: Any,
    matches_attribute: Any,
    catalogue: frozenset[tuple[str, str]],
    wanted_indexes: Sequence[int],
) -> Select[Any]:
    in_components = build_rows_in_version_query(COMPONENTS, lineage).subquery(
        "components_in_version"
    )
    names_a_component = (
        select(literal_column("1"))
        .select_from(in_components)
        .where(
            func.lower(in_components.c.component_type) == held.c.target_key,
            in_components.c.name == in_values.c.text_value,
        )
        .exists()
    )
    statement = (
        select(
            in_values.c.component_type,
            in_values.c.component_name,
            in_values.c.attribute,
            in_values.c.text_value,
            held.c.rule_index,
        )
        .join(held, _build_referrer_condition(in_values, held) & matches_attribute)
        .where(held.c.rule_index.in_(wanted_indexes))
        .where(~names_a_component)
    )
    if catalogue:
        statement = statement.where(~_build_catalogue_condition(in_values, held, catalogue))
    return statement.distinct()


def _build_catalogue_condition(
    in_values: Any, held: Any, catalogue: frozenset[tuple[str, str]]
) -> Any:
    entries = values(
        column("entry_type", Text), column("entry_name", Text), name="catalogue_entries"
    ).data(sorted(catalogue))
    return (
        select(literal_column("1"))
        .select_from(entries)
        .where(
            held.c.also_catalogue,
            entries.c.entry_type == held.c.target_key,
            entries.c.entry_name == in_values.c.text_value,
        )
        .exists()
    )


def _build_values_in_version(lineage: Lineage) -> Any:
    return (
        build_rows_in_version_query(VALUES, lineage)
        .subquery("rows_in_version")
        .select()
        .where(literal_column("rows_in_version.text_value").isnot(None))
        .where(literal_column("rows_in_version.is_unmapped").is_(False))
        .subquery("values_in_version")
    )


def _build_rule_table(rows: Sequence[RuleRow], name: str) -> Any:
    return values(
        column("rule_index", Integer),
        column("referrer_key", Text),
        column("attribute", Text),
        column("target_key", Text),
        column("also_catalogue", Boolean),
        name=name,
    ).data([tuple(row) for row in rows])


def _build_referrer_condition(in_values: Any, held: Any) -> Any:
    return func.lower(in_values.c.component_type) == held.c.referrer_key


def _list_wanted_indexes(
    rules: Sequence[ComponentReferenceRule], strength: ReferenceStrength | None
) -> list[int]:
    return [
        index for index, rule in enumerate(rules) if strength is None or rule.strength is strength
    ]
