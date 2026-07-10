"""Regression tests for the registry -> OpenAPI projection.

The projection layer is a ci_script rather than part of the installed
package, so it is loaded by file path. Row-parsing behaviour is covered in
``test_registry_vocabulary.py`` (the vocabulary now lives in the package);
these tests lock the projection itself:

  - ``static``-typed fields are numbers, not strings (the p_init regression)
  - non-finite defaults select ``ExtendedFloat``
  - build-level behaviour: the typo'd required-with-default field is
    projected but not required, wholly derived components are omitted,
    duplicate list_names fail loudly
"""

from __future__ import annotations

import importlib.util
import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

from tz_ps_composer.registry.vocabulary import UNSET, FieldType

Row = Callable[..., dict[str, str]]


def _load_projection() -> ModuleType:
    path = Path(__file__).parents[1] / "ci_scripts" / "generate_openapi_components.py"
    spec = importlib.util.spec_from_file_location("generate_openapi_components", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Registered so dataclass/enum machinery can resolve the module by name;
    # runs at collection time -- keep this the only loader of that name.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gen = _load_projection()


class TestBaseSchema:
    def test_static_is_numeric(self) -> None:
        """p_init regression: static-typed fields are numbers, not strings."""
        schema = gen._base_schema(FieldType.STATIC, UNSET)
        assert schema == {"type": "number"}

    def test_non_finite_default_uses_extended_float(self) -> None:
        schema = gen._base_schema(FieldType.STATIC_OR_SERIES, "Infinity")
        assert schema == {"$ref": "#/ExtendedFloat"}

    def test_geometry_is_string(self) -> None:
        assert gen._base_schema(FieldType.GEOMETRY, UNSET) == {"type": "string"}


def _registry(components: dict[str, Any]) -> dict[str, Any]:
    return {"components": components}


def _component(row: Row, list_name: str) -> dict[str, Any]:
    return {
        "list_name": list_name,
        "attributes": [
            row(attribute="name", type="string", unit="", default="", status="Input (required)"),
            row(attribute="model", status=" Input (required)", type="string", default="t"),
            row(attribute="p_init", type="static", default=""),
            row(attribute="p", type="series", status="Output"),
        ],
    }


class TestBuild:
    def test_typo_field_is_projected_but_not_required(self, registry_row: Row) -> None:
        """The typo'd status parses and projects; the registry default makes
        it omittable (required-with-default fields are filled by PyPSA, so
        write schemas must not demand them -- Line.r would otherwise break
        the canonical example-1 flow). Only name, which has no default,
        stays required."""
        spec = gen.build(_registry({"Widget": _component(registry_row, "widgets")}))
        widget = spec["WidgetInput"]
        assert "model" in widget["properties"]
        assert widget["properties"]["model"]["default"] == "t"
        assert widget["required"] == ["name", "component_type"]
        assert widget["properties"]["p_init"]["type"] == "number"
        assert "p" not in widget["properties"]  # Output never projected

    def test_wholly_derived_component_omitted(self, registry_row: Row) -> None:
        derived = {
            "list_name": "ghosts",
            "attributes": [registry_row(attribute="x", status="Output")],
        }
        spec = gen.build(
            _registry({"Ghost": derived, "Widget": _component(registry_row, "widgets")})
        )
        assert "GhostInput" not in spec
        assert spec["ComponentTypeName"]["enum"] == ["widgets"]

    def test_duplicate_list_name_raises(self, registry_row: Row) -> None:
        components = {
            "Widget": _component(registry_row, "widgets"),
            "Gadget": _component(registry_row, "widgets"),
        }
        with pytest.raises(ValueError, match="duplicate list_name"):
            gen.build(_registry(components))

    def test_update_schema_has_no_required(self, registry_row: Row) -> None:
        spec = gen.build(_registry({"Widget": _component(registry_row, "widgets")}))
        assert "required" not in spec["WidgetUpdate"]  # merge-patch bodies are partial

    def test_discriminator_const_matches_mapping_token(self, registry_row: Row) -> None:
        spec = gen.build(_registry({"Widget": _component(registry_row, "widgets")}))
        assert spec["WidgetInput"]["properties"]["component_type"]["const"] == "widgets"
        assert spec["ComponentInput"]["discriminator"]["mapping"] == {"widgets": "#/WidgetInput"}

    def test_content_hash_is_stable(self, registry_row: Row) -> None:
        registry = _registry({"Widget": _component(registry_row, "widgets")})
        assert gen.build(registry)["x-content-hash"] == gen.build(registry)["x-content-hash"]
