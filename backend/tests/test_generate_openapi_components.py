"""Regression tests for the registry -> OpenAPI projection.

The projection layer is a ci_script rather than part of the installed
package, so it is loaded by file path. These tests lock the behaviours
review found broken or fragile on #21:

  - PyPSA 1.2.4's transformers.csv carries ``' Input (required)'`` with a
    leading space on ``model``; the old ``startswith("Input")`` check
    silently dropped the field
  - ``static``-typed fields fell through a string catch-all and were
    emitted as ``type: string``
  - unknown registry vocabulary must fail loudly (with component/field
    context) instead of regenerating green and wrong
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


def _load_projection() -> ModuleType:
    path = Path(__file__).parents[1] / "ci_scripts" / "generate_openapi_components.py"
    spec = importlib.util.spec_from_file_location("generate_openapi_components", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gen = _load_projection()


def _row(**overrides: str) -> dict[str, str]:
    row = {
        "attribute": "p_nom",
        "type": "float",
        "unit": "MW",
        "default": "0",
        "description": "Nominal power.",
        "status": "Input (optional)",
    }
    row.update(overrides)
    return row


class TestAttributeFromRow:
    def test_strips_leading_space_in_status(self) -> None:
        """The transformers.csv typo: ' Input (required)' must parse as required."""
        attr = gen.Attribute.from_row(_row(attribute="model", status=" Input (required)"))
        assert attr.status is gen.Status.INPUT_REQUIRED
        assert attr.is_input

    def test_unknown_status_raises(self) -> None:
        with pytest.raises(ValueError):
            gen.Attribute.from_row(_row(status="Output (statistics)"))

    def test_unknown_type_raises(self) -> None:
        with pytest.raises(ValueError):
            gen.Attribute.from_row(_row(type="complex"))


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
        result = gen.interpret_default(raw)
        assert result == expected
        # == alone can't pin coercion: 0.0 == 0 and 1 == True in Python,
        # so also require the exact type (int vs float vs bool vs str)
        assert type(result) is type(expected)

    @pytest.mark.parametrize("raw", ["", "n/a", "None", "  "])
    def test_unset_sentinels(self, raw: str) -> None:
        assert gen.interpret_default(raw) is gen._UNSET


class TestBaseSchema:
    def test_static_is_numeric(self) -> None:
        """p_init regression: static-typed fields are numbers, not strings."""
        schema = gen._base_schema(gen.FieldType.STATIC, gen._UNSET)
        assert schema == {"type": "number"}

    def test_non_finite_default_uses_extended_float(self) -> None:
        schema = gen._base_schema(gen.FieldType.STATIC_OR_SERIES, "Infinity")
        assert schema == {"$ref": "#/ExtendedFloat"}

    def test_geometry_is_string(self) -> None:
        assert gen._base_schema(gen.FieldType.GEOMETRY, gen._UNSET) == {"type": "string"}


class TestParseAttributes:
    def test_unknown_vocabulary_carries_component_context(self) -> None:
        component = {"attributes": [_row(attribute="p_max_pu", type="mystery")]}
        with pytest.raises(ValueError, match=r"Generator\.p_max_pu"):
            gen.parse_attributes("Generator", component)

    def test_missing_column_carries_component_context(self) -> None:
        broken = _row()
        del broken["status"]
        with pytest.raises(ValueError, match=r"Generator\.p_nom.*missing column"):
            gen.parse_attributes("Generator", {"attributes": [broken]})

    def test_input_series_rejected_with_context(self) -> None:
        component = {"attributes": [_row(attribute="p_series", type="series")]}
        with pytest.raises(ValueError, match=r"Generator\.p_series.*series-typed Input"):
            gen.parse_attributes("Generator", component)

    def test_output_series_is_fine(self) -> None:
        component = {"attributes": [_row(attribute="p", type="series", status="Output")]}
        attributes = gen.parse_attributes("Generator", component)
        assert len(attributes) == 1
        assert not attributes[0].is_input


def _registry(components: dict[str, Any]) -> dict[str, Any]:
    return {"components": components}


class TestBuild:
    def _component(self, list_name: str) -> dict[str, Any]:
        return {
            "list_name": list_name,
            "attributes": [
                _row(
                    attribute="name",
                    type="string",
                    unit="",
                    default="",
                    status="Input (required)",
                ),
                _row(attribute="model", status=" Input (required)", type="string", default="t"),
                _row(attribute="p_init", type="static", default=""),
                _row(attribute="p", type="series", status="Output"),
            ],
        }

    def test_typo_field_is_projected_and_required(self) -> None:
        spec = gen.build(_registry({"Widget": self._component("widgets")}))
        widget = spec["WidgetInput"]
        assert "model" in widget["properties"]
        assert widget["required"] == ["name", "component_type", "model"]
        assert widget["properties"]["p_init"]["type"] == "number"
        assert "p" not in widget["properties"]  # Output never projected

    def test_wholly_derived_component_omitted(self) -> None:
        derived = {"list_name": "ghosts", "attributes": [_row(attribute="x", status="Output")]}
        spec = gen.build(_registry({"Ghost": derived, "Widget": self._component("widgets")}))
        assert "GhostInput" not in spec
        assert spec["ComponentTypeName"]["enum"] == ["widgets"]

    def test_duplicate_list_name_raises(self) -> None:
        components = {
            "Widget": self._component("widgets"),
            "Gadget": self._component("widgets"),
        }
        with pytest.raises(ValueError, match="duplicate list_name"):
            gen.build(_registry(components))

    def test_update_schema_has_no_required(self) -> None:
        spec = gen.build(_registry({"Widget": self._component("widgets")}))
        assert "required" not in spec["WidgetUpdate"]  # merge-patch bodies are partial

    def test_discriminator_const_matches_mapping_token(self) -> None:
        spec = gen.build(_registry({"Widget": self._component("widgets")}))
        assert spec["WidgetInput"]["properties"]["component_type"]["const"] == "widgets"
        assert spec["ComponentInput"]["discriminator"]["mapping"] == {"widgets": "#/WidgetInput"}

    def test_content_hash_is_stable(self) -> None:
        registry = _registry({"Widget": self._component("widgets")})
        assert gen.build(registry)["x-content-hash"] == gen.build(registry)["x-content-hash"]
