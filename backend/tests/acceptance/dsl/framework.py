from __future__ import annotations

import json
import re
from typing import TYPE_CHECKING

from tests.acceptance.drivers.interfaces import (
    CurveSupport,
    FieldKind,
    FrameworkDriver,
    MeasureGroup,
    MethodFacts,
    NamedReference,
    QuantityKind,
    VocabularyQuantity,
)

if TYPE_CHECKING:
    from collections.abc import Sequence

    from pydantic import JsonValue

    from tests.acceptance.dsl.root import Dsl

_NONE = "none"
_KINDS: dict[str, FieldKind] = {"an input": "input", "a variable": "variable", "a result": "result"}
_GROUPS: dict[str, MeasureGroup] = {"measures": "measures", "built-ins": "built-ins"}
_LISTED_COLUMNS = {"dimensions", "arguments"}
_ANY_TYPE = "any"
_SIGNS = {"one sign": True, "either sign": False}
_QUANTITY_KINDS: dict[str, QuantityKind] = {"variable": "variable", "input": "input"}


def parse_names(listed: str) -> list[str]:
    """Reads "a, b and c" as its names, and "none" or an empty cell as none."""
    if listed.strip() in ("", _NONE):
        return []
    return [name.strip() for name in re.split(r",\s*|\s+and\s+", listed) if name.strip()]


def _parse_value(written: str) -> JsonValue:
    """A scenario writes a value as JSON, and "none" for no value."""
    if written == _NONE:
        return None
    read: JsonValue = json.loads(written)
    return read


class FrameworkDsl:
    def __init__(self, root: Dsl) -> None:
        self._root = root

    @property
    def _driver(self) -> FrameworkDriver:
        return self._root.drivers.framework

    def confirm_installed(self, framework: str, version: str) -> None:
        self._driver.confirm_installed(framework, version)

    def confirm_read_as(self, spelling: str, framework: str, version: str) -> None:
        self._driver.confirm_read_as(spelling, framework, version)

    def confirm_not_installed(self, framework: str) -> None:
        self._driver.confirm_not_installed(framework)

    def confirm_component_type_count(self, framework: str, count: int) -> None:
        self._driver.confirm_component_type_count(framework, count)

    def confirm_not_declared(self, framework: str, component_type: str) -> None:
        self._driver.confirm_component_type_not_declared(framework, component_type)

    def confirm_no_unit_in_descriptions(self, framework: str, component_type: str) -> None:
        self._driver.confirm_no_unit_in_descriptions(framework, component_type)

    def confirm_field_settings(
        self,
        framework: str,
        component_type: str,
        field: str,
        *,
        unit: str,
        default: str,
        required: str,
    ) -> None:
        read_unit = _parse_value(unit)
        read_required = _parse_value(required)
        self._driver.confirm_field_settings(
            framework,
            component_type,
            field,
            None if read_unit is None else str(read_unit),
            _parse_value(default),
            None if read_required is None else bool(read_required),
        )

    def confirm_ranked(self, framework: str, component_type: str, kind: str, fields: str) -> None:
        self._driver.confirm_ranked(
            framework, component_type, kind == "outputs", parse_names(fields)
        )

    def confirm_no_default_rank(self, framework: str, component_type: str, field: str) -> None:
        self._driver.confirm_no_default_rank(framework, component_type, field)

    def confirm_curve(
        self,
        framework: str,
        component_type: str,
        field: str,
        *,
        along: str,
        scaled_by: str,
        sign: str,
    ) -> None:
        capacity = None if scaled_by == "nothing" else str(_parse_value(scaled_by))
        curve = CurveSupport(x=along, scaled_by=capacity, one_sign=_SIGNS[sign])
        self._driver.confirm_curve(framework, component_type, field, curve)

    def confirm_no_curve(self, framework: str, component_type: str, field: str) -> None:
        self._driver.confirm_curve(framework, component_type, field, None)

    def confirm_field_kind(
        self, framework: str, component_type: str, field: str, kind: str
    ) -> None:
        self._driver.confirm_field_kind(framework, component_type, field, _KINDS[kind])

    def confirm_names_component(
        self,
        framework: str,
        component_type: str,
        field: str,
        *,
        strength: str,
        target: str,
        or_standard_type: bool = False,
    ) -> None:
        reference = NamedReference(
            kind="component",
            component_types=(target,),
            strength="required" if strength == "required" else "advisory",
            also_catalogue=or_standard_type,
        )
        self._driver.confirm_field_reference(framework, component_type, field, reference)

    def confirm_names_type_held(
        self, framework: str, component_type: str, field: str, *, strength: str, held_by: str
    ) -> None:
        reference = NamedReference(
            kind="component",
            type_from_field=held_by,
            strength="required" if strength == "required" else "advisory",
        )
        self._driver.confirm_field_reference(framework, component_type, field, reference)

    def confirm_names_attribute(
        self, framework: str, component_type: str, field: str, target: str
    ) -> None:
        reference = NamedReference(kind="attribute", component_type=target)
        self._driver.confirm_field_reference(framework, component_type, field, reference)

    def confirm_names_nothing(self, framework: str, component_type: str, field: str) -> None:
        self._driver.confirm_field_reference(framework, component_type, field, None)

    def confirm_port_family(
        self, framework: str, component_type: str, family: str, *, base: str, direction: str
    ) -> None:
        self._driver.confirm_port_family(
            framework, component_type, family, base, direction == "input"
        )

    def confirm_no_port_families(self, framework: str, component_type: str) -> None:
        self._driver.confirm_no_port_families(framework, component_type)

    def confirm_family_pattern(
        self, framework: str, component_type: str, family: str, member: str, non_member: str
    ) -> None:
        self._driver.confirm_family_pattern(framework, component_type, family, member, non_member)

    def confirm_family_members(
        self, framework: str, component_type: str, family: str, members: str
    ) -> None:
        self._driver.confirm_family_members(framework, component_type, family, members)

    def confirm_family_names_component(
        self, framework: str, component_type: str, family: str, target: str
    ) -> None:
        reference = NamedReference(kind="component", component_types=(target,), strength="required")
        self._driver.confirm_family_reference(framework, component_type, family, reference)

    def confirm_family_names_nothing(
        self, framework: str, component_type: str, family: str
    ) -> None:
        self._driver.confirm_family_reference(framework, component_type, family, None)

    def confirm_referrers(
        self, framework: str, component_type: str, referrers: str, *, exactly: bool = False
    ) -> None:
        self._driver.confirm_referrers(
            framework, component_type, parse_names(referrers), exactly=exactly
        )

    def confirm_not_referrer(self, framework: str, component_type: str, referrer: str) -> None:
        self._driver.confirm_not_referrer(framework, component_type, referrer)

    def confirm_family_referrers(
        self, framework: str, component_type: str, family: str, referrers: Sequence[str]
    ) -> None:
        self._driver.confirm_family_referrers(framework, component_type, family, referrers)

    def confirm_referrer_order(self, framework: str, component_type: str) -> None:
        self._driver.confirm_referrer_order(framework, component_type)

    def confirm_shipped_standard_types(self, framework: str, component_type: str) -> None:
        self._driver.confirm_shipped_standard_types(framework, component_type)

    def confirm_standard_type(
        self, framework: str, component_type: str, name: str, values: dict[str, str]
    ) -> None:
        self._driver.confirm_standard_type(
            framework,
            component_type,
            name,
            {key: _parse_value(written) for key, written in values.items()},
        )

    def confirm_no_standard_types(self, framework: str, component_type: str) -> None:
        self._driver.confirm_no_standard_types(framework, component_type)

    def confirm_measures(self, framework: str, group: str, table: Sequence[Sequence[str]]) -> None:
        header, *rows = table
        expected = [
            dict(
                _parse_measure_cell(column, cell) for column, cell in zip(header, row, strict=True)
            )
            for row in rows
        ]
        self._driver.confirm_measures(framework, _GROUPS[group], expected)

    def confirm_method_order(self, framework: str, methods: str) -> None:
        self._driver.confirm_method_order(framework, parse_names(methods))

    def confirm_method(
        self,
        framework: str,
        method: str,
        *,
        label: str,
        needs: str,
        writes: str,
        has_objective: bool,
        options: str | None = None,
    ) -> None:
        """``options`` names every option the method takes, when given."""
        facts = MethodFacts(
            label=label,
            preconditions=tuple(parse_names("" if needs == "nothing" else needs)),
            writes=writes,
            has_objective=has_objective,
        )
        self._driver.confirm_method(framework, method, facts)
        if options is not None:
            self._driver.confirm_method_options(framework, method, parse_names(options))

    def confirm_method_options(self, framework: str, method: str, options: str) -> None:
        self._driver.confirm_method_options(framework, method, parse_names(options))

    def confirm_method_description(self, framework: str, method: str, description: str) -> None:
        self._driver.confirm_method_description(framework, method, description)

    def confirm_takes_constraints(self, framework: str) -> None:
        self._driver.confirm_takes_constraints(framework)

    def confirm_vocabulary_includes(self, framework: str, table: Sequence[Sequence[str]]) -> None:
        self._driver.confirm_vocabulary_includes(framework, _parse_quantities(table))

    def confirm_vocabulary_lists(self, framework: str, table: Sequence[Sequence[str]]) -> None:
        self._driver.confirm_vocabulary_lists(framework, _parse_quantities(table))

    def confirm_vocabulary_names_none(self, framework: str, names: str) -> None:
        self._driver.confirm_vocabulary_names_none(framework, parse_names(names))

    def confirm_vocabulary_order(self, framework: str, component_types: str) -> None:
        self._driver.confirm_vocabulary_order(framework, parse_names(component_types))

    def confirm_vocabulary_filter_keys(self, framework: str, keys: str) -> None:
        self._driver.confirm_vocabulary_filter_keys(framework, parse_names(keys))

    def confirm_measure_keys(self, framework: str, keys: str) -> None:
        self._driver.confirm_measure_keys(framework, parse_names(keys))

    def confirm_vocabulary_not_installed(self, framework: str) -> None:
        self._driver.confirm_vocabulary_not_installed(framework)


def _parse_quantities(table: Sequence[Sequence[str]]) -> list[VocabularyQuantity]:
    """``table`` names its columns ``name``, ``kind`` and ``filter keys``."""
    header, *rows = table
    if list(header) != ["name", "kind", "filter keys"]:
        raise ValueError(f"a quantity table names name, kind and filter keys, not {header}")
    return [
        VocabularyQuantity(name, _QUANTITY_KINDS[kind], tuple(parse_names(keys)))
        for name, kind, keys in rows
    ]


def _parse_measure_cell(column: str, cell: str) -> tuple[str, JsonValue]:
    if column == "component types":
        return "component_types", None if cell == _ANY_TYPE else list(parse_names(cell))
    if column in _LISTED_COLUMNS:
        return column, list(parse_names(cell))
    return column, cell
