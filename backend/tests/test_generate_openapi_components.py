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
import re
import sys
from collections.abc import Callable
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import yaml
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
        assert spec["ComponentTypeUrlSegment"]["enum"] == ["widgets"]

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
        assert spec["WidgetInput"]["properties"]["component_type"]["const"] == "Widget"
        assert spec["ComponentInput"]["discriminator"]["mapping"] == {"Widget": "#/WidgetInput"}
        assert spec["ComponentTypeUrlSegment"]["enum"] == ["widgets"]
        assert spec["ComponentTypeDiscriminator"]["enum"] == ["Widget"]

    def test_content_hash_is_stable(self, registry_row: Row) -> None:
        registry = _registry({"Widget": _component(registry_row, "widgets")})
        assert gen.build(registry)["x-content-hash"] == gen.build(registry)["x-content-hash"]


@pytest.fixture(scope="module")
def spec() -> dict[str, Any]:
    # The committed artefact, not a fresh build: the bug this guards is only
    # visible where both projections exist, and gen.build runs on a synthetic
    # registry with no models to compare against.
    loaded: dict[str, Any] = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
    return loaded


class TestDiscriminatorAgreesWithTheModels:
    """The schema's `component_type` value must be the one the models carry."""

    def test_the_committed_artefact_matches_the_generator(self) -> None:
        # Otherwise every assertion below tests a file nobody regenerated. No CI
        # job runs `make openapi-check`, so this is what makes drift fail.
        assert gen.main(["--check"]) == 0

    def test_every_schema_const_matches_its_models_literal(self, spec: dict[str, Any]) -> None:
        from tz_ps_pypsa import models as generated

        for component_type in generated.component_types:
            stem = component_type.name
            const = spec[f"{stem}Input"]["properties"]["component_type"]["const"]
            literal = getattr(generated, stem).model_fields["component_type"].default
            assert const == literal, f"{stem}: schema says {const!r}, model says {literal!r}"

    @pytest.mark.parametrize(
        "union,suffix",
        [("Component", ""), ("ComponentInput", "Input"), ("ComponentUpdate", "Update")],
    )
    def test_the_union_mapping_is_keyed_by_the_same_value(
        self, spec: dict[str, Any], union: str, suffix: str
    ) -> None:
        # Both unions build their mapping from a separate comprehension, so one
        # can drift while the other is right.
        mapping = spec[union]["discriminator"]["mapping"]
        for stem, target in mapping.items():
            assert target == f"#/{stem}{suffix}"
            assert spec[f"{stem}{suffix}"]["properties"]["component_type"]["const"] == stem

    @pytest.mark.parametrize(
        "union,suffix",
        [("Component", ""), ("ComponentInput", "Input"), ("ComponentUpdate", "Update")],
    )
    def test_the_union_members_and_its_mapping_cover_the_same_types(
        self, spec: dict[str, Any], union: str, suffix: str
    ) -> None:
        # Iterating the mapping alone cannot see a type missing from it.
        mapping = spec[union]["discriminator"]["mapping"]
        members = {r["$ref"].removeprefix("#/").removesuffix(suffix) for r in spec[union]["oneOf"]}
        assert set(mapping) == members
        assert set(mapping) == set(spec["ComponentTypeDiscriminator"]["enum"])

    def test_both_enums_name_every_component_type(self, spec: dict[str, Any]) -> None:
        # The plural is the URL segment and the singular the body value, so each
        # has to be complete on its own; a spot check on one pair would miss a
        # partial migration.
        from tz_ps_pypsa import models as generated

        assert spec["ComponentTypeUrlSegment"]["enum"] == [
            c.list_name for c in generated.component_types
        ]
        assert spec["ComponentTypeDiscriminator"]["enum"] == [
            c.name for c in generated.component_types
        ]


def _explanation(text: str, *, ends_before: str) -> str:
    """The claim about the two component-type spellings, whitespace-normalised.

    Raises ValueError if the claim's opening phrase is gone, rather than
    returning an empty string that would compare equal to another empty one.
    """
    whole = " ".join(text.split())
    return whole[whole.index("Each entry carries both spellings") :].split(ends_before)[0].strip()


class TestTheHandWrittenContract:
    def test_every_cross_file_reference_resolves(self) -> None:
        # core-api.yaml points into the generated file by name. Nothing else
        # checks those land, so a rename here is only discovered by whoever next
        # runs an SDK generator.
        core = (gen.OUTPUT_DEFAULT.parent / "core-api.yaml").read_text(encoding="utf-8")
        spec = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
        referenced = set(re.findall(r"\./components\.gen\.yaml#/(\w+)", core))
        assert referenced, "expected core-api.yaml to reference the generated schemas"
        assert referenced <= set(spec), f"dangling: {sorted(referenced - set(spec))}"

    def test_the_component_types_explanation_matches_the_code_it_describes(self) -> None:
        # The explanation of why both spellings are published is written twice: here,
        # and in the docstring of the function that answers the endpoint. `make
        # openapi-check` validates only the generated half of the contract, so one
        # copy can be corrected and the other left asserting the opposite.
        from tz_ps_http.vocabulary import every_spelling

        core = yaml.safe_load(
            (gen.OUTPUT_DEFAULT.parent / "core-api.yaml").read_text(encoding="utf-8")
        )
        described = core["components"]["schemas"]["ComponentTypesResponse"]["properties"][
            "component_types"
        ]["description"]

        # Compared for equality, not containment. Containment passes when the
        # published half is trimmed to any prefix of the docstring, and the
        # published half is the copy a client actually reads.
        published = _explanation(described, ends_before="`url_token` is the plural")
        documented = _explanation(str(every_spelling.__doc__), ends_before="Raises")

        assert "a framework may pair them any way it likes" in published
        assert published == documented


class TestUnmappedIsPublishedOnTheReadSchemaOnly:
    """`unmapped` carries what the framework declares nothing about. It reaches a
    response, so a schema with additionalProperties:false has to name it or a
    contract-validating client rejects the body. The app answers 422 for a request
    body that holds it, so naming it on a write schema would publish a property the
    write path refuses.
    """

    def test_the_read_schema_names_it(self) -> None:
        spec = gen.component_schemas("Bus", [])

        assert "unmapped" in spec["Bus"]["properties"]

    def test_the_write_schemas_do_not_name_it(self) -> None:
        spec = gen.component_schemas("Bus", [])

        assert "unmapped" not in spec["BusInput"]["properties"]
        assert "unmapped" not in spec["BusUpdate"]["properties"]

    def test_it_is_never_required(self) -> None:
        spec = gen.component_schemas("Bus", [])

        assert "unmapped" not in spec["Bus"]["required"]

    def test_it_holds_the_scalar_kinds_a_component_value_can_be(self) -> None:
        spec = gen.component_schemas("Bus", [])
        additional = spec["Bus"]["properties"]["unmapped"]["additionalProperties"]

        assert set(additional["type"]) == {"boolean", "integer", "number", "string"}


class TestTheReadSchemaIsWhatAResponseIsCheckedAgainst:
    def test_the_read_union_is_what_a_response_body_references(self) -> None:
        core = (gen.OUTPUT_DEFAULT.parent / "core-api.yaml").read_text(encoding="utf-8")

        assert "'./components.gen.yaml#/Component'" in core

    def test_the_read_schema_carries_the_write_properties_too(self) -> None:
        spec = gen.component_schemas("Bus", [])
        write_only = set(spec["BusInput"]["properties"]) - set(spec["Bus"]["properties"])

        assert not write_only
