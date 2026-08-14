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
from tz_ps_pypsa.registry import UNSET, FieldType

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
        # Both are the component type as the models spell it. The plural is the
        # URL segment, and stays on ComponentTypeName.
        spec = gen.build(_registry({"Widget": _component(registry_row, "widgets")}))
        assert spec["WidgetInput"]["properties"]["component_type"]["const"] == "Widget"
        assert spec["ComponentInput"]["discriminator"]["mapping"] == {"Widget": "#/WidgetInput"}
        assert spec["ComponentTypeName"]["enum"] == ["widgets"]
        assert spec["ComponentTypeToken"]["enum"] == ["Widget"]

    def test_content_hash_is_stable(self, registry_row: Row) -> None:
        registry = _registry({"Widget": _component(registry_row, "widgets")})
        assert gen.build(registry)["x-content-hash"] == gen.build(registry)["x-content-hash"]


class TestDiscriminatorAgreesWithTheModels:
    """The schema's `component_type` value must be the one the models carry.

    Nothing compared the two projections before: the discriminator test above
    checks the OpenAPI file against itself, so the two drifted - the schema said
    `links` where every model, every stored network and PyPSA said `Link`.
    """

    def test_every_schema_const_matches_its_models_literal(self) -> None:
        import yaml
        from tz_ps_pypsa import models as generated

        spec = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
        for component_type in generated.component_types:
            stem = component_type.name
            const = spec[f"{stem}Input"]["properties"]["component_type"]["const"]
            literal = getattr(generated, stem).model_fields["component_type"].default
            assert const == literal, f"{stem}: schema says {const!r}, model says {literal!r}"

    def test_the_union_mapping_is_keyed_by_the_same_value(self) -> None:
        import yaml

        spec = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
        mapping = spec["ComponentInput"]["discriminator"]["mapping"]
        for stem, target in mapping.items():
            assert target == f"#/{stem}Input"
            assert spec[f"{stem}Input"]["properties"]["component_type"]["const"] == stem

    def test_the_url_token_stays_plural(self) -> None:
        # The path is /networks/{id}/components/{type} and lists components of
        # one type, so that segment is a collection and keeps its plural.
        import yaml

        spec = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
        assert "links" in spec["ComponentTypeName"]["enum"]
        assert "Link" not in spec["ComponentTypeName"]["enum"]
