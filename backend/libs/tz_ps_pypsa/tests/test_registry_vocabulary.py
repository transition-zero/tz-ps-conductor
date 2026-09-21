"""Tests for the shared registry vocabulary (tz_ps_pypsa.registry).

Moved from the OpenAPI projection's tests when the vocabulary was promoted
into the package; these lock the row-parsing behaviours every projection
depends on:

  - PyPSA 1.3.0's transformers.csv carries ``' Input (required)'`` with a
    leading space on ``model``; parsing must normalise it
  - unknown registry vocabulary must fail loudly with component/field
    context instead of silently mis-projecting
  - default interpretation must pin exact types (0 vs 0.0 vs False)
"""

from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_pypsa.registry import (
    UNSET,
    Attribute,
    FieldType,
    Status,
    load_registry_document,
    parse_attributes,
    parse_default,
    read_registry_version,
)

Row = Callable[..., dict[str, str]]


class TestAttributeFromRow:
    def test_strips_leading_space_in_status(self, registry_row: Row) -> None:
        """The transformers.csv typo: ' Input (required)' must parse as required."""
        attr = Attribute.parse_row(registry_row(attribute="model", status=" Input (required)"))
        assert attr.status is Status.INPUT_REQUIRED
        assert attr.is_input

    def test_unknown_status_raises(self, registry_row: Row) -> None:
        with pytest.raises(ValueError):
            Attribute.parse_row(registry_row(status="Output (statistics)"))

    def test_unknown_type_raises(self, registry_row: Row) -> None:
        with pytest.raises(ValueError):
            Attribute.parse_row(registry_row(type="complex"))

    def test_piecewise_token_parses(self, registry_row: Row) -> None:
        attr = Attribute.parse_row(registry_row(type="static or piecewise or series"))
        assert attr.type is FieldType.STATIC_OR_PIECEWISE_OR_SERIES


class TestIsRequiredInput:
    """Required means required-with-no-default: PyPSA's `Input (required)`
    status is optimisation guidance, and where a registry default exists
    (Line.r default 0, Transformer.model default "t") PyPSA fills it on add,
    so writes may omit the field. Example-1 adds its line without r."""

    def test_required_without_default(self, registry_row: Row) -> None:
        attr = Attribute.parse_row(registry_row(status="Input (required)", default=""))
        assert attr.is_required_input

    def test_required_with_default_is_omittable(self, registry_row: Row) -> None:
        attr = Attribute.parse_row(registry_row(status="Input (required)", default="0"))
        assert not attr.is_required_input

    def test_optional_never_required(self, registry_row: Row) -> None:
        attr = Attribute.parse_row(registry_row(status="Input (optional)", default=""))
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
        result = parse_default(raw)
        assert result == expected
        # == alone can't pin coercion: 0.0 == 0 and 1 == True in Python,
        # so also require the exact type (int vs float vs bool vs str)
        assert type(result) is type(expected)

    @pytest.mark.parametrize("raw", ["", "n/a", "None", "  "])
    def test_unset_sentinels(self, raw: str) -> None:
        assert parse_default(raw) is UNSET


class TestTheArtefactItself:
    """The whole document, for a consumer that reads it rather than asking a question.

    A file reader projects every component the registry describes, so it needs the
    document itself; the alternative is finding another package's data file by path and
    parsing the same 155 KB a second time.
    """

    def test_the_document_is_reachable(self) -> None:
        assert set(load_registry_document()) >= {"components", "standard_types", "source"}

    def test_it_is_the_same_document_the_rest_of_the_registry_reads(self) -> None:
        assert load_registry_document()["source"]["pypsa_version"] == read_registry_version()

    def test_it_is_read_once(self) -> None:
        assert load_registry_document() is load_registry_document()
