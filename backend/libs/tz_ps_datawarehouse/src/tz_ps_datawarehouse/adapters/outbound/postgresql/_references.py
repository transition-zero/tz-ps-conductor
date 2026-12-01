"""The reference questions answered in SQL, over the value rows of one version.

Each query reads the rows through ``_lineage.build_rows_in_version_query``, as every read of
a version's rows must, and answers only the references that name nothing: the anti-join
stays in the database, so a network of 20,000 components sends back an empty answer rather
than 20,000 rows.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Iterator, Sequence
from typing import Any, NamedTuple

from sqlalchemy import (
    Boolean,
    Integer,
    Select,
    Text,
    and_,
    column,
    func,
    literal_column,
    select,
    values,
)
from tz_ps_models import ComponentReferenceRule, ComponentReferenceRules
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
generic plan for any values, and the generic plan for this anti-join is 20 to 30 times
slower. Writing the values into the statement would avoid that too, and would put a
caller's component name into SQL text.
"""

HASH_THE_ANTI_JOIN = "SET LOCAL enable_nestloop = off"
"""Every reference query runs under this too.

PostgreSQL estimates one row where the anti-join's own side holds one for each component,
because the type name is matched through ``lower(btrim(...))``, whose selectivity it cannot
read. On that estimate it plans a nested loop and reads the components again for every
candidate row. One such statement measured 1.83s at 5,001 components, where the hash join
the planner chooses by itself at 20,001 measured 0.03s.
"""


_WHITESPACE = " \t\n\r\x0b\x0c"
"""The ASCII whitespace ``str.strip`` removes.

``str.strip`` removes every Unicode space as well, and PostgreSQL's ``lower`` differs from
Python's for a few letters, so a type name holding either is matched here and not there. A
framework declares its type names, and `PortFamily.pattern` already requires a pattern that
reads the same in Python and in ECMAScript, so neither reaches a stored network.
"""


def _normalise(column: Any) -> Any:
    """A stored type name as ``tz_ps_models.references.normalise_type_name`` reads it."""
    return func.lower(func.btrim(column, _WHITESPACE))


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
    """The declared attributes whose target type comes from another field of the same
    component, such as a Shape's ``idx``. One statement each, because each names its own
    companion field."""
    return [rule for rule in rules.named if rule.type_from_field is not None]


def list_grown_rules_with_a_chosen_type(
    rules: ComponentReferenceRules,
) -> list[tuple[int, ComponentReferenceRule]]:
    """The same, for a port family, with each rule's place in ``rules.grown``.

    A grown rule holds its family's pattern where a declared rule holds an attribute name,
    so the attribute is matched by the family that owns it rather than by equality.
    """
    return [
        (rule_index, rule)
        for rule_index, rule in enumerate(rules.grown)
        if rule.type_from_field is not None
    ]


def build_named_unresolved_query(
    lineage: Lineage, rules: ComponentReferenceRules, strength: ReferenceStrength | None
) -> Select[Any]:
    """The attributes a type declares, matched by name."""
    in_values = _build_values_in_version(lineage)
    rows = list(iterate_rule_rows(rules.named))
    return _build_unresolved_query(
        lineage,
        in_values,
        _build_rule_table(rows),
        rows,
        rules.catalogue,
        lambda values_in_version, held: values_in_version.c.attribute == held.c.attribute,
        _list_wanted_indexes(rules.named, strength),
    )


def build_grown_unresolved_query(
    lineage: Lineage, rules: ComponentReferenceRules, strength: ReferenceStrength | None
) -> Select[Any]:
    """The attributes a port family grows, matched by the family's pattern, because the name
    it grows is not declared.

    Two statements, because SQL filters before it reduces: the inner one chooses the family
    that owns each attribute, and the outer one reads that family's rule. One statement
    would let a later family answer an attribute whose first family the strength filter or
    the anti-join had already removed, where the model layer reads the first family and
    nothing else.
    """
    chosen = _build_chosen_family_query(lineage, rules).subquery("chosen_family")
    rows = list(iterate_rule_rows(rules.grown))
    held = _build_rule_table(rows)
    targets = _build_target_table(rows)
    in_components = build_rows_in_version_query(COMPONENTS, lineage).subquery(
        "components_in_version"
    )
    names_a_component = (
        select(literal_column("1"))
        .select_from(targets)
        .join(in_components, _normalise(in_components.c.component_type) == targets.c.target_key)
        .where(
            targets.c.rule_index == held.c.rule_index,
            in_components.c.name == chosen.c.text_value,
        )
        .exists()
    )
    statement = (
        select(
            chosen.c.component_type,
            chosen.c.component_name,
            chosen.c.attribute,
            chosen.c.text_value,
            held.c.rule_index,
        )
        # A family that names no component answers nothing, so its rows hold no rule.
        .join(held, held.c.rule_index == chosen.c.rule_index)
        .where(held.c.rule_index.in_(_list_wanted_indexes(rules.grown, strength)))
        .where(~names_a_component)
    )
    if rules.catalogue:
        statement = statement.where(
            ~_build_catalogue_condition(chosen, held, targets, rules.catalogue)
        )
    return statement.distinct()


def _build_chosen_family_query(lineage: Lineage, rules: ComponentReferenceRules) -> Select[Any]:
    """For each attribute a port family grows, the pattern of the first family that matches
    it, whether or not that family names a component.

    An attribute the type declares is grown by no family, as
    ``ComponentType.find_reference`` reads the declared field first.
    """
    in_values = _build_values_in_version(lineage)
    families = values(
        column("referrer_key", Text),
        column("position", Integer),
        column("pattern", Text),
        column("rule_index", Integer),
        name="port_families",
    ).data([tuple(family) for family in sorted(rules.families)])
    statement = (
        select(
            in_values.c.component_type,
            in_values.c.component_name,
            in_values.c.attribute,
            in_values.c.text_value,
            families.c.rule_index,
        )
        .join(
            families,
            (families.c.referrer_key == _normalise(in_values.c.component_type))
            & _build_pattern_condition(in_values, families.c.pattern),
        )
        # `Select.distinct(*expressions)` renders DISTINCT ON, and the dialect's own
        # `distinct_on` needs SQLAlchemy 2.1, where the `postgresql` extra admits 2.0.
        .distinct(in_values.c.component_type, in_values.c.component_name, in_values.c.attribute)
        .order_by(
            in_values.c.component_type,
            in_values.c.component_name,
            in_values.c.attribute,
            families.c.position,
        )
    )
    overlapping = _list_declared_matches(rules)
    if overlapping:
        statement = statement.where(~_build_declared_condition(in_values, overlapping))
    return statement


def _list_declared_matches(rules: ComponentReferenceRules) -> list[tuple[str, str]]:
    """Each type and attribute where a port family's pattern matches an attribute that type
    declares. The model layer answers such an attribute from the declared field, so no
    pattern may reach it. Usually empty: a framework writes its patterns to miss the fields
    it declares."""
    return sorted(
        {
            (referrer_key, attribute)
            for family in rules.families
            for referrer_key, attribute in rules.declared
            if referrer_key == family.referrer_key and re.fullmatch(family.pattern, attribute)
        }
    )


def build_held_component_keys_query(
    lineage: Lineage, keys: Sequence[tuple[str, str]]
) -> Select[Any]:
    """Which of ``keys`` the version holds, each as the type name and the name it stores.

    The keys go into a table of their own and the rows join against it, so the database
    answers the keys asked about rather than every component row of the version. ``keys``
    hold the type name as ``normalise_type_name`` reads it.
    """
    rows = build_rows_in_version_query(COMPONENTS, lineage).subquery("in_version")
    wanted = values(column("component_type", Text), column("name", Text), name="wanted_keys").data(
        list(keys)
    )
    return (
        select(rows.c.component_type, rows.c.name)
        .select_from(rows)
        .join(
            wanted,
            and_(
                wanted.c.component_type == _normalise(rows.c.component_type),
                wanted.c.name == rows.c.name,
            ),
        )
    )


def _build_declared_condition(in_values: Any, overlapping: Sequence[tuple[str, str]]) -> Any:
    declared = values(
        column("referrer_key", Text), column("attribute", Text), name="declared_attributes"
    ).data(list(overlapping))
    return (
        select(literal_column("1"))
        .select_from(declared)
        .where(
            declared.c.referrer_key == _normalise(in_values.c.component_type),
            declared.c.attribute == in_values.c.attribute,
        )
        .exists()
    )


def build_chosen_type_unresolved_query(
    lineage: Lineage, rule: ComponentReferenceRule, catalogue: frozenset[tuple[str, str]]
) -> Select[Any]:
    """One declared attribute whose target type comes from another field of the same
    component, such as a Shape's ``idx``, which names a component of the type its
    ``component`` field holds.
    """
    in_values = _build_values_in_version(lineage)
    return _build_chosen_type_query(
        lineage, in_values, rule, catalogue, in_values.c.attribute == rule.attribute
    )


def build_grown_chosen_type_unresolved_query(
    lineage: Lineage,
    rules: ComponentReferenceRules,
    rule_index: int,
    catalogue: frozenset[tuple[str, str]],
) -> Select[Any]:
    """The same, for the port family that sits at ``rule_index`` of ``rules.grown``.

    The family that owns each attribute is chosen first, as the grown query chooses it, so a
    later family does not answer an attribute an earlier one owns.
    """
    chosen = _build_chosen_family_query(lineage, rules).subquery("chosen_family")
    return _build_chosen_type_query(
        lineage,
        chosen,
        rules.grown[rule_index],
        catalogue,
        chosen.c.rule_index == rule_index,
    )


def _build_chosen_type_query(
    lineage: Lineage,
    in_values: Any,
    rule: ComponentReferenceRule,
    catalogue: frozenset[tuple[str, str]],
    attribute_condition: Any,
) -> Select[Any]:
    """The companion field is another value row of the same component, so the query joins the
    version's value rows to themselves. A component that holds no companion value is not
    checked, as the model layer does not check it.
    """
    companion = _build_values_in_version(lineage).alias("chosen_type")
    in_components = build_rows_in_version_query(COMPONENTS, lineage).subquery(
        "components_in_version"
    )
    chosen_key = _normalise(companion.c.text_value)
    names_a_component = (
        select(literal_column("1"))
        .select_from(in_components)
        .where(
            _normalise(in_components.c.component_type) == chosen_key,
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
        .where(_normalise(in_values.c.component_type) == rule.referrer_key)
        .where(attribute_condition)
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


def _build_unresolved_query(
    lineage: Lineage,
    in_values: Any,
    held: Any,
    rows: Sequence[RuleRow],
    catalogue: frozenset[tuple[str, str]],
    build_attribute_condition: Callable[[Any, Any], Any],
    wanted_indexes: Sequence[int],
) -> Select[Any]:
    """One row for each attribute that names nothing by any of its rule's target types.

    The targets sit in a table of their own, read inside the anti-join: a rule that may name
    a Bus or a Carrier resolves when either one holds the name, so a join on one target at a
    time would answer a reference that resolves.
    """
    targets = _build_target_table(rows)
    in_components = build_rows_in_version_query(COMPONENTS, lineage).subquery(
        "components_in_version"
    )
    names_a_component = (
        select(literal_column("1"))
        .select_from(targets)
        .join(
            in_components,
            _normalise(in_components.c.component_type) == targets.c.target_key,
        )
        .where(
            targets.c.rule_index == held.c.rule_index,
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
        .join(
            held,
            _build_referrer_condition(in_values, held) & build_attribute_condition(in_values, held),
        )
        .where(held.c.rule_index.in_(wanted_indexes))
        .where(~names_a_component)
    )
    if catalogue:
        statement = statement.where(
            ~_build_catalogue_condition(in_values, held, targets, catalogue)
        )
    return statement.distinct()


def _build_catalogue_condition(
    in_values: Any, held: Any, targets: Any, catalogue: frozenset[tuple[str, str]]
) -> Any:
    entries = values(
        column("entry_type", Text), column("entry_name", Text), name="catalogue_entries"
    ).data(sorted(catalogue))
    return (
        select(literal_column("1"))
        .select_from(targets)
        .join(entries, entries.c.entry_type == targets.c.target_key)
        .where(
            held.c.also_catalogue,
            targets.c.rule_index == held.c.rule_index,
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
        # A blank value names nothing, and the model layer does not check one.
        .where(literal_column("rows_in_version.text_value") != "")
        .where(literal_column("rows_in_version.is_unmapped").is_(False))
        .subquery("values_in_version")
    )


def _build_rule_table(rows: Sequence[RuleRow]) -> Any:
    """One row for each rule, however many types its attribute may name."""
    held = {(row.rule_index, row.referrer_key, row.attribute, row.also_catalogue) for row in rows}
    return values(
        column("rule_index", Integer),
        column("referrer_key", Text),
        column("attribute", Text),
        column("also_catalogue", Boolean),
        name="reference_rules",
    ).data(sorted(held))


def _build_target_table(rows: Sequence[RuleRow]) -> Any:
    """One row for each type a rule's attribute may name."""
    return values(
        column("rule_index", Integer),
        column("target_key", Text),
        name="reference_targets",
    ).data(sorted({(row.rule_index, row.target_key) for row in rows}))


def _build_pattern_condition(in_values: Any, pattern: Any) -> Any:
    """A port family's pattern, anchored: PostgreSQL's ``~`` matches a substring where
    Python's ``fullmatch`` matches the whole attribute.

    ``concat`` rather than ``||``, which shares a precedence class with ``~``: written with
    ``||`` the match binds first and the whole expression reads as text.
    """
    return in_values.c.attribute.op("~", is_comparison=True)(func.concat("^(?:", pattern, ")$"))


def _build_referrer_condition(in_values: Any, held: Any) -> Any:
    return _normalise(in_values.c.component_type) == held.c.referrer_key


def _list_wanted_indexes(
    rules: Sequence[ComponentReferenceRule], strength: ReferenceStrength | None
) -> list[int]:
    """Which rules the fixed-target statement answers.

    A rule naming a `type_from_field` is left out whether or not it also names
    `component_types`: the field it names holds the one target type, so the chosen-type
    statement answers it, and this one would answer the dead types beside it.
    """
    return [
        index
        for index, rule in enumerate(rules)
        if rule.type_from_field is None and (strength is None or rule.strength is strength)
    ]
