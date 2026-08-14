"""Tests for the shared registry vocabulary (tz_ps_pypsa.registry).

Moved from the OpenAPI projection's tests when the vocabulary was promoted
into the package; these lock the row-parsing behaviours every projection
depends on:

  - PyPSA 1.2.4's transformers.csv carries ``' Input (required)'`` with a
    leading space on ``model``; parsing must normalise it
  - unknown registry vocabulary must fail loudly with component/field
    context instead of silently mis-projecting
  - default interpretation must pin exact types (0 vs 0.0 vs False)
"""

from __future__ import annotations

import re
from collections.abc import Callable

import pytest
from tz_ps_pypsa.registry import (
    UNSET,
    Attribute,
    PortExpansion,
    PortFamily,
    Status,
    interpret_default,
    parse_attributes,
)

Row = Callable[..., dict[str, str]]


class TestAttributeFromRow:
    def test_strips_leading_space_in_status(self, registry_row: Row) -> None:
        """The transformers.csv typo: ' Input (required)' must parse as required."""
        attr = Attribute.from_row(registry_row(attribute="model", status=" Input (required)"))
        assert attr.status is Status.INPUT_REQUIRED
        assert attr.is_input

    def test_unknown_status_raises(self, registry_row: Row) -> None:
        with pytest.raises(ValueError):
            Attribute.from_row(registry_row(status="Output (statistics)"))

    def test_unknown_type_raises(self, registry_row: Row) -> None:
        with pytest.raises(ValueError):
            Attribute.from_row(registry_row(type="complex"))


class TestIsRequiredInput:
    """Required means required-with-no-default: PyPSA's `Input (required)`
    status is optimisation guidance, and where a registry default exists
    (Line.r default 0, Transformer.model default "t") PyPSA fills it on add,
    so writes may omit the field. Example-1 adds its line without r."""

    def test_required_without_default(self, registry_row: Row) -> None:
        attr = Attribute.from_row(registry_row(status="Input (required)", default=""))
        assert attr.is_required_input

    def test_required_with_default_is_omittable(self, registry_row: Row) -> None:
        attr = Attribute.from_row(registry_row(status="Input (required)", default="0"))
        assert not attr.is_required_input

    def test_optional_never_required(self, registry_row: Row) -> None:
        attr = Attribute.from_row(registry_row(status="Input (optional)", default=""))
        assert not attr.is_required_input


class TestParseAttributes:
    def test_unknown_vocabulary_carries_component_context(self, registry_row: Row) -> None:
        component = {"attributes": [registry_row(attribute="p_max_pu", type="mystery")]}
        with pytest.raises(ValueError, match=r"Generator\.p_max_pu"):
            parse_attributes("Generator", component)

    def test_missing_column_carries_component_context(self, registry_row: Row) -> None:
        broken = registry_row()
        del broken["status"]
        with pytest.raises(ValueError, match=r"Generator\.p_nom.*missing column"):
            parse_attributes("Generator", {"attributes": [broken]})

    def test_input_series_rejected_with_context(self, registry_row: Row) -> None:
        component = {"attributes": [registry_row(attribute="p_series", type="series")]}
        with pytest.raises(ValueError, match=r"Generator\.p_series.*series-typed Input"):
            parse_attributes("Generator", component)

    def test_output_series_is_fine(self, registry_row: Row) -> None:
        component = {"attributes": [registry_row(attribute="p", type="series", status="Output")]}
        attributes = parse_attributes("Generator", component)
        assert len(attributes) == 1
        assert not attributes[0].is_input


class TestInterpretDefault:
    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            ("0", 0),
            ("0.", 0.0),
            ("0.005", 0.005),
            ("True", True),
            ("False", False),
            ("inf", "Infinity"),
            ("-inf", "-Infinity"),
            ("nan", "NaN"),
            ("PQ", "PQ"),
            ("  t  ", "t"),
        ],
    )
    def test_mappings(self, raw: str, expected: object) -> None:
        result = interpret_default(raw)
        assert result == expected
        # == alone can't pin coercion: 0.0 == 0 and 1 == True in Python,
        # so also require the exact type (int vs float vs bool vs str)
        assert type(result) is type(expected)

    @pytest.mark.parametrize("raw", ["", "n/a", "None", "  "])
    def test_unset_sentinels(self, raw: str) -> None:
        assert interpret_default(raw) is UNSET


_LINK_PORT_EXPANSION = {
    "port_pattern": r"(?:[2-9]|[1-9]\d+)",
    "families": [
        {"name": "bus", "base": "bus1", "input": True},
        {"name": "efficiency", "base": "efficiency", "input": True},
        {"name": "p", "base": "p1", "input": False},
    ],
}


class TestPortExpansion:
    def test_a_component_that_cannot_grow_ports_parses_to_nothing(self) -> None:
        assert PortExpansion.from_registry(None) is None

    def test_families_parse_in_registry_order(self) -> None:
        expansion = PortExpansion.from_registry(_LINK_PORT_EXPANSION)
        assert expansion is not None
        assert [f.name for f in expansion.families] == ["bus", "efficiency", "p"]
        assert expansion.families[0] == PortFamily(name="bus", base="bus1", is_input=True)

    def test_an_output_family_is_never_admitted(self) -> None:
        # p2 expands p1, a solved output, so admitting it would make the
        # expansion more permissive than the attribute it expands.
        expansion = PortExpansion.from_registry(_LINK_PORT_EXPANSION)
        assert expansion is not None
        admitted = expansion.admitted({"bus1", "efficiency", "p1"})
        assert [f.name for f in admitted] == ["bus", "efficiency"]

    def test_a_family_whose_base_is_undeclared_is_not_admitted(self) -> None:
        # A projection that does not declare the base has nothing to clone, so
        # promising the family would type its members against nothing.
        expansion = PortExpansion.from_registry(_LINK_PORT_EXPANSION)
        assert expansion is not None
        assert [f.name for f in expansion.admitted({"bus1"})] == ["bus"]

    def test_one_family_gets_an_anchored_pattern(self) -> None:
        expansion = PortExpansion.from_registry(_LINK_PORT_EXPANSION)
        assert expansion is not None
        pattern = re.compile(expansion.pattern_for(expansion.families[0]))
        assert pattern.match("bus2") and pattern.match("bus1000")
        assert not pattern.match("bus1") and not pattern.match("bus02")
        assert not pattern.match("efficiency2")

    def test_the_alternation_captures_which_family_a_name_joins(self) -> None:
        expansion = PortExpansion.from_registry(_LINK_PORT_EXPANSION)
        assert expansion is not None
        admitted = expansion.admitted({"bus1", "efficiency"})
        pattern = re.compile(expansion.alternation_pattern(admitted))

        assert pattern.match("bus2").group("family") == "bus"  # type: ignore[union-attr]
        assert pattern.match("efficiency9").group("family") == "efficiency"  # type: ignore[union-attr]
        assert pattern.match("p2") is None

    def test_the_longest_family_name_wins_when_one_prefixes_another(self) -> None:
        # `delay` beside `cyclic_delay` is fine, but `bus` beside `bus1` would
        # make `bus12` ambiguous: the longer alternative has to be tried first.
        expansion = PortExpansion.from_registry(
            {
                "port_pattern": r"(?:[2-9]|[1-9]\d+)",
                "families": [
                    {"name": "bus", "base": "b", "input": True},
                    {"name": "bus1", "base": "b", "input": True},
                ],
            }
        )
        assert expansion is not None
        pattern = re.compile(expansion.alternation_pattern(expansion.admitted({"b"})))

        assert pattern.match("bus12").group("family") == "bus1"  # type: ignore[union-attr]
