from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from dataclasses import asdict
from typing import TYPE_CHECKING, Any

from tz_ps_pypsa.registry import load_registry_document

from tests.acceptance.drivers.interfaces import VocabularyQuantity

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    from pydantic import JsonValue

    from tests.acceptance.drivers.interfaces import (
        CurveSupport,
        FieldKind,
        MeasureGroup,
        MethodFacts,
        NamedReference,
    )

Description = dict[str, Any]

_SHIPPED_TABLES = {"LineType": "line_types", "TransformerType": "transformer_types"}


class FrameworkChecks(ABC):
    """The checks both framework drivers make. A reader answers in the shape the API's
    body holds, so the library driver builds that shape from the library's models."""

    @abstractmethod
    def _list_installed(self) -> list[Description]:
        """Each installed framework's ``name`` and ``version``."""

    @abstractmethod
    def _find_framework(self, framework: str) -> Description | None:
        """The framework's ``name`` and ``version``, or None when it is not installed."""

    @abstractmethod
    def _list_component_types(self, framework: str) -> list[Description]: ...

    @abstractmethod
    def _find_component_type(self, framework: str, component_type: str) -> Description | None:
        """The type described with its descriptions, or None when the framework does not
        declare it."""

    @abstractmethod
    def _list_standard_types(self, framework: str, component_type: str) -> list[Description]: ...

    @abstractmethod
    def _list_measures(self, framework: str, group: MeasureGroup) -> list[Description]: ...

    @abstractmethod
    def _list_methods(self, framework: str) -> list[Description]:
        """Each method with its descriptions, and its options' names under ``options``."""

    @abstractmethod
    def _is_taking_constraints(self, framework: str) -> bool: ...

    @abstractmethod
    def _find_constraint_vocabulary(self, framework: str) -> Description | None:
        """The ``quantities``, each a ``name``, a ``kind`` and its ``filter_keys``, the
        vocabulary's ``filter_keys`` and the measures' ``measure_keys``, or None when the
        framework is not installed."""

    def confirm_installed(self, framework: str, version: str) -> None:
        installed = self._list_installed()
        if {"name": framework, "version": version} not in installed:
            raise AssertionError(
                f"expected {framework!r} at version {version!r} installed, found {installed}"
            )

    def confirm_read_as(self, spelling: str, framework: str, version: str) -> None:
        found = self._find_framework(spelling)
        if found != {"name": framework, "version": version}:
            raise AssertionError(
                f"expected {spelling!r} to read as {framework!r} at version {version!r}, "
                f"found {found}"
            )

    def confirm_not_installed(self, framework: str) -> None:
        found = self._find_framework(framework)
        if found is not None:
            raise AssertionError(f"expected {framework!r} not installed, found {found}")

    def confirm_component_type_count(self, framework: str, count: int) -> None:
        declared = [held["component_type"] for held in self._list_component_types(framework)]
        if len(declared) != count:
            raise AssertionError(
                f"expected {framework} to declare {count} component types, found {declared}"
            )

    def confirm_component_type_not_declared(self, framework: str, component_type: str) -> None:
        found = self._find_component_type(framework, component_type)
        if found is not None:
            raise AssertionError(
                f"expected {framework} to declare no {component_type!r}, found {found}"
            )

    def confirm_no_unit_in_descriptions(self, framework: str, component_type: str) -> None:
        fields = [held for held in self._read(framework, component_type)["fields"] if held["unit"]]
        if not fields:
            raise AssertionError(f"expected a field of {component_type} with a unit")
        repeating = [
            held["name"] for held in fields if f"[{held['unit']}]" in (held["description"] or "")
        ]
        if repeating:
            raise AssertionError(f"expected no description to name its unit, found {repeating}")

    def confirm_field_settings(
        self,
        framework: str,
        component_type: str,
        field: str,
        unit: str | None,
        default: JsonValue,
        required: bool | None,
    ) -> None:
        held = self._find_field(framework, component_type, field)
        found = [held["unit"], held["default"], held["required"]]
        # Compared as JSON text because 0 == False in Python.
        if json.dumps(found) != json.dumps([unit, default, required]):
            raise AssertionError(
                f"expected {component_type}.{field} to have unit {unit!r}, default {default!r} "
                f"and required {required!r}, found {found}"
            )

    def confirm_ranked(
        self, framework: str, component_type: str, outputs: bool, fields: Sequence[str]
    ) -> None:
        ranked = sorted(
            (held["default_rank"], held["name"])
            for held in self._read(framework, component_type)["fields"]
            if held["default_rank"] is not None and held["is_output"] is outputs
        )
        expected = [(rank, name) for rank, name in enumerate(fields, start=1)]
        if ranked != expected:
            raise AssertionError(
                f"expected the ranked {'outputs' if outputs else 'inputs'} of {component_type} "
                f"to be {expected}, found {ranked}"
            )

    def confirm_no_default_rank(self, framework: str, component_type: str, field: str) -> None:
        held = self._find_field(framework, component_type, field)
        if held["default_rank"] is not None:
            raise AssertionError(f"expected {component_type}.{field} to have no rank, found {held}")

    def confirm_curve(
        self, framework: str, component_type: str, field: str, curve: CurveSupport | None
    ) -> None:
        held = self._find_field(framework, component_type, field)
        expected = None if curve is None else asdict(curve)
        if held["curve"] != expected:
            raise AssertionError(
                f"expected {component_type}.{field} to take the curve {expected}, "
                f"found {held['curve']}"
            )

    def confirm_field_kind(
        self, framework: str, component_type: str, field: str, kind: FieldKind
    ) -> None:
        held = self._find_field(framework, component_type, field)
        if held["kind"] != kind:
            raise AssertionError(
                f"expected {component_type}.{field} to be read as {kind!r}, found {held['kind']!r}"
            )

    def confirm_field_reference(
        self, framework: str, component_type: str, field: str, reference: NamedReference | None
    ) -> None:
        held = self._find_field(framework, component_type, field)
        _validate_reference(f"{component_type}.{field}", held["references"], reference)

    def confirm_port_family(
        self, framework: str, component_type: str, family: str, base: str, is_input: bool
    ) -> None:
        held = self._find_family(framework, component_type, family)
        found = (held["base"], held["input"])
        if found != (base, is_input):
            raise AssertionError(
                f"expected family {family!r} of {component_type} based on {base!r} with input "
                f"{is_input}, found {held}"
            )

    def confirm_no_port_families(self, framework: str, component_type: str) -> None:
        families = self._read(framework, component_type)["port_families"]
        if families:
            raise AssertionError(f"expected {component_type} to grow no ports, found {families}")

    def confirm_family_pattern(
        self, framework: str, component_type: str, family: str, member: str, non_member: str
    ) -> None:
        pattern = self._find_family(framework, component_type, family)["pattern"]
        if not re.fullmatch(pattern, member) or re.fullmatch(pattern, non_member):
            raise AssertionError(
                f"expected the pattern {pattern!r} to match {member!r} and not {non_member!r}"
            )

    def confirm_family_members(
        self, framework: str, component_type: str, family: str, members: str
    ) -> None:
        held = self._find_family(framework, component_type, family)
        if held["members"] != members:
            raise AssertionError(
                f"expected family {family!r} of {component_type} to list {members!r}, "
                f"found {held['members']!r}"
            )

    def confirm_family_reference(
        self, framework: str, component_type: str, family: str, reference: NamedReference | None
    ) -> None:
        held = self._find_family(framework, component_type, family)
        _validate_reference(f"family {family!r} of {component_type}", held["references"], reference)

    def confirm_referrers(
        self, framework: str, component_type: str, referrers: Sequence[str], *, exactly: bool
    ) -> None:
        listed = self._list_field_referrers(framework, component_type)
        missing = [referrer for referrer in referrers if referrer not in listed]
        if missing or (exactly and listed != list(referrers)):
            raise AssertionError(
                f"expected {component_type} to be named by {list(referrers)}, found {listed}"
            )

    def confirm_not_referrer(self, framework: str, component_type: str, referrer: str) -> None:
        listed = self._list_field_referrers(framework, component_type)
        if not listed or referrer in listed:
            raise AssertionError(
                f"expected {component_type} to be named by fields other than {referrer!r}, "
                f"found {listed}"
            )

    def confirm_family_referrers(
        self, framework: str, component_type: str, family: str, referrers: Sequence[str]
    ) -> None:
        listed = self._read(framework, component_type)["referenced_by"]
        expected = [
            {
                "component_type": referrer,
                "field": family,
                "pattern": self._find_family(framework, referrer, family)["pattern"],
            }
            for referrer in referrers
        ]
        families = [held for held in listed if held["field"] == family and held["pattern"]]
        if families != expected:
            raise AssertionError(
                f"expected {component_type} named by family {family!r} of {list(referrers)} "
                f"with its pattern, found {listed}"
            )

    def confirm_referrer_order(self, framework: str, component_type: str) -> None:
        listed = self._read(framework, component_type)["referenced_by"]
        described = {
            held["component_type"]: self._read(framework, held["component_type"]) for held in listed
        }

        def rank(referrer: Description) -> tuple[str, int]:
            declared = described[referrer["component_type"]]
            names = [held["name"] for held in declared["fields"]]
            if referrer["pattern"] is not None:
                families = [held["name"] for held in declared["port_families"]]
                return declared["url_token"], len(names) + families.index(referrer["field"])
            return declared["url_token"], names.index(referrer["field"])

        if len(listed) < 2:
            raise AssertionError(
                f"expected two or more referrers of {component_type}, found {listed}"
            )
        if listed != sorted(listed, key=rank):
            raise AssertionError(
                f"expected the referrers of {component_type} by url token, then in declared "
                f"order, found {listed}"
            )

    def confirm_shipped_standard_types(self, framework: str, component_type: str) -> None:
        table = load_registry_document()["standard_types"][_SHIPPED_TABLES[component_type]]
        shipped = sorted(row["name"] for row in table)
        listed = [held["name"] for held in self._list_standard_types(framework, component_type)]
        if not shipped or listed != shipped:
            raise AssertionError(
                f"expected the {component_type} standard types {shipped}, found {listed}"
            )

    def confirm_standard_type(
        self, framework: str, component_type: str, name: str, values: Mapping[str, JsonValue]
    ) -> None:
        listed = {
            held["name"]: held for held in self._list_standard_types(framework, component_type)
        }
        if name not in listed:
            raise AssertionError(f"expected standard type {name!r}, found {sorted(listed)}")
        held = {key: listed[name]["values"].get(key) for key in values}
        if held != dict(values):
            raise AssertionError(f"expected {name!r} to hold {dict(values)}, found {held}")

    def confirm_no_standard_types(self, framework: str, component_type: str) -> None:
        listed = self._list_standard_types(framework, component_type)
        if listed:
            raise AssertionError(f"expected no {component_type} standard types, found {listed}")

    def confirm_measures(
        self, framework: str, group: MeasureGroup, expected: Sequence[Mapping[str, JsonValue]]
    ) -> None:
        listed = self._list_measures(framework, group)
        found = [
            {key: held[key] for key in wanted}
            for held, wanted in zip(listed, expected, strict=False)
        ]
        if len(listed) != len(expected) or found != [dict(row) for row in expected]:
            raise AssertionError(
                f"expected the {framework} {group} {list(expected)}, found {listed}"
            )

    def confirm_method_order(self, framework: str, methods: Sequence[str]) -> None:
        listed = [held["name"] for held in self._list_methods(framework)]
        if listed != list(methods):
            raise AssertionError(
                f"expected the {framework} methods {list(methods)}, found {listed}"
            )

    def confirm_method(self, framework: str, method: str, facts: MethodFacts) -> None:
        held = self._find_method(framework, method)
        found = (
            held["label"],
            tuple(held["preconditions"]),
            held["writes"],
            held["has_objective"],
        )
        expected = (facts.label, facts.preconditions, facts.writes, facts.has_objective)
        if found != expected:
            raise AssertionError(f"expected method {method!r} to be {expected}, found {found}")

    def confirm_method_options(self, framework: str, method: str, options: Sequence[str]) -> None:
        held = self._find_method(framework, method)["options"]
        if held != list(options):
            raise AssertionError(
                f"expected method {method!r} to take the options {list(options)}, found {held}"
            )

    def confirm_method_description(self, framework: str, method: str, description: str) -> None:
        held = self._find_method(framework, method)["description"]
        if held != description:
            raise AssertionError(
                f"expected method {method!r} described as {description!r}, found {held!r}"
            )

    def confirm_takes_constraints(self, framework: str) -> None:
        if not self._is_taking_constraints(framework):
            raise AssertionError(f"expected {framework} to take custom constraints, found not")

    def confirm_vocabulary_includes(
        self, framework: str, quantities: Sequence[VocabularyQuantity]
    ) -> None:
        listed = {held.name: held for held in self._list_quantities(framework)}
        missing = [held for held in quantities if listed.get(held.name) != held]
        if missing:
            found = [listed.get(held.name) for held in missing]
            raise AssertionError(f"expected the {framework} quantities {missing}, found {found}")

    def confirm_vocabulary_lists(
        self, framework: str, quantities: Sequence[VocabularyQuantity]
    ) -> None:
        listed = self._list_quantities(framework)
        if listed != list(quantities):
            raise AssertionError(
                f"expected the {framework} quantities {list(quantities)}, found {listed}"
            )

    def confirm_vocabulary_names_none(self, framework: str, names: Sequence[str]) -> None:
        named = [held.name for held in self._list_quantities(framework) if held.name in names]
        if named:
            raise AssertionError(f"expected {framework} to name none of {names}, found {named}")

    def confirm_vocabulary_order(self, framework: str, component_types: Sequence[str]) -> None:
        listed = self._list_quantities(framework)
        found = [(held.name.split(".")[0], held.kind) for held in listed]
        rank = {"variable": 0, "input": 1}
        expected = sorted(
            found,
            key=lambda held: (
                component_types.index(held[0]) if held[0] in component_types else -1,
                rank[held[1]],
            ),
        )
        types = list(dict.fromkeys(component_type for component_type, _ in found))
        if types != list(component_types) or found != expected:
            raise AssertionError(
                f"expected the quantities of {list(component_types)} in that order, each "
                f"type's variables first, found {[held.name for held in listed]}"
            )

    def confirm_vocabulary_filter_keys(self, framework: str, keys: Sequence[str]) -> None:
        found = self._get_constraint_vocabulary(framework)["filter_keys"]
        if found != list(keys):
            raise AssertionError(f"expected {framework} to filter by {list(keys)}, found {found}")

    def confirm_measure_keys(self, framework: str, keys: Sequence[str]) -> None:
        found = self._get_constraint_vocabulary(framework)["measure_keys"]
        if found != list(keys):
            raise AssertionError(
                f"expected {framework}'s measures to group by {list(keys)}, found {found}"
            )

    def confirm_vocabulary_not_installed(self, framework: str) -> None:
        found = self._find_constraint_vocabulary(framework)
        if found is not None:
            raise AssertionError(f"expected {framework!r} not installed, found {found}")

    def _get_constraint_vocabulary(self, framework: str) -> Description:
        found = self._find_constraint_vocabulary(framework)
        if found is None:
            raise AssertionError(f"expected {framework!r} installed, found it is not")
        return found

    def _list_quantities(self, framework: str) -> list[VocabularyQuantity]:
        return [
            VocabularyQuantity(held["name"], held["kind"], tuple(held["filter_keys"]))
            for held in self._get_constraint_vocabulary(framework)["quantities"]
        ]

    def _read(self, framework: str, component_type: str) -> Description:
        found = self._find_component_type(framework, component_type)
        if found is None:
            raise AssertionError(f"expected {framework} to declare {component_type!r}")
        return found

    def _find_field(self, framework: str, component_type: str, field: str) -> Description:
        fields: dict[str, Description] = {
            held["name"]: held for held in self._read(framework, component_type)["fields"]
        }
        if field not in fields:
            raise AssertionError(f"expected {component_type} to have field {field!r}")
        return fields[field]

    def _find_family(self, framework: str, component_type: str, family: str) -> Description:
        families: dict[str, Description] = {
            held["name"]: held for held in self._read(framework, component_type)["port_families"]
        }
        if family not in families:
            raise AssertionError(
                f"expected {component_type} to have port family {family!r}, "
                f"found {sorted(families)}"
            )
        return families[family]

    def _list_field_referrers(self, framework: str, component_type: str) -> list[str]:
        return [
            f"{held['component_type']}.{held['field']}"
            for held in self._read(framework, component_type)["referenced_by"]
            if held["pattern"] is None
        ]

    def _find_method(self, framework: str, method: str) -> Description:
        methods = {held["name"]: held for held in self._list_methods(framework)}
        if method not in methods:
            raise AssertionError(f"expected {framework} to declare method {method!r}")
        return methods[method]


def _validate_reference(
    location: str, held: Description | None, reference: NamedReference | None
) -> None:
    expected = None if reference is None else asdict(reference)
    if expected is not None:
        expected["component_types"] = list(reference.component_types)  # type: ignore[union-attr]
    if held != expected:
        raise AssertionError(f"expected {location} to name {expected}, found {held}")
