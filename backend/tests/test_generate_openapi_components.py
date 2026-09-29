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
from tz_ps_models.values import is_breakpoint
from tz_ps_pypsa.registry import UNSET, Attribute, FieldType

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

    def test_piecewise_token_is_numeric(self) -> None:
        schema = gen._base_schema(FieldType.STATIC_OR_PIECEWISE_OR_SERIES, UNSET)
        assert schema == {"type": "number"}

    def test_a_curve_capable_attribute_admits_a_mapping_too(self) -> None:
        # The write path accepts `{"0": 0, "500": 400000}` for one of these, so
        # a schema saying `number` alone refuses a body the API takes.
        schema = gen._base_schema(FieldType.FLOAT, UNSET, takes_a_curve=True)

        assert schema["oneOf"][0] == {"type": "number"}
        curve = schema["oneOf"][1]
        assert curve["type"] == "object"
        assert curve["additionalProperties"] == {"type": "number"}
        assert curve["minProperties"] == 2

    def test_piecewise_token_description_names_the_series_option(self, registry_row: Row) -> None:
        attr = Attribute.parse_row(registry_row(type="static or piecewise or series"))
        assert "a per-timestep series is set separately" in gen._description(attr)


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
            c.url_token for c in generated.component_types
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
        from tz_ps_composer.component_type_spellings import list_component_type_spellings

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
        documented = _explanation(str(list_component_type_spellings.__doc__), ends_before="Raises")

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


class TestTheContractPublishesACurve:
    """A curve is written in the component body, so all three schemas carry it:
    the two write schemas because a client sends one, and the read schema
    because the response returns one."""

    @pytest.fixture(scope="class")
    def committed(self) -> dict[str, Any]:
        loaded: dict[str, Any] = yaml.safe_load(gen.OUTPUT_DEFAULT.read_text(encoding="utf-8"))
        return loaded

    @pytest.mark.parametrize("schema", ["Generator", "GeneratorInput", "GeneratorUpdate"])
    def test_a_curve_capable_attribute_admits_a_mapping(
        self, committed: dict[str, Any], schema: str
    ) -> None:
        published = committed[schema]["properties"]["capital_cost"]

        assert any(option.get("type") == "object" for option in published["oneOf"])

    def test_an_attribute_that_takes_no_curve_stays_a_number(
        self, committed: dict[str, Any]
    ) -> None:
        published = committed["GeneratorInput"]["properties"]["p_nom"]

        assert published["type"] == "number"
        assert "oneOf" not in published

    def test_the_description_does_not_promise_an_order(self, committed: dict[str, Any]) -> None:
        # A JSON object's members carry no order, and the write path sorts the
        # breakpoints. Asking a client to write them in order states a
        # requirement the format cannot express and the runtime ignores.
        described = committed["GeneratorInput"]["properties"]["capital_cost"]["oneOf"]
        curve = next(option for option in described if option.get("type") == "object")

        assert "increase" not in curve["description"]
        assert "same number" in curve["description"]

    def test_the_description_names_the_curve(self, committed: dict[str, Any]) -> None:
        described = committed["GeneratorInput"]["properties"]["capital_cost"]["description"]

        assert "curve" in described


# The keys whose whole mapping is deliberately one node, shared between a
# component's read, write and merge-patch schemas. Sharing a property's own
# schema is what must not happen, so the check is an allow-list: naming the
# suspect keys instead would miss the alias, which PyYAML writes under the
# reusing key (`capital_cost: *id001`) rather than on any key of the schema.
_MAY_SHARE_A_NODE = ("properties", "patternProperties", "unmapped")


def test_no_property_schema_is_shared_between_properties() -> None:
    """A shared nested object is dumped once and aliased everywhere else, and an
    OpenAPI file threaded with YAML anchors is hard to read and not every tool
    resolves them. The same reason `component_schemas` deep-copies.
    """
    emitted = gen.OUTPUT_DEFAULT.read_text(encoding="utf-8")
    shared = [
        line
        for line in emitted.splitlines()
        if ("&id" in line or "*id" in line)
        and not any(line.strip().startswith(f"{key}:") for key in _MAY_SHARE_A_NODE)
    ]

    assert shared == []


class TestTheCurveKeyPattern:
    """The published key pattern and the write path read the same grammar, so a
    validating client neither refuses a body the API takes nor accepts one it
    refuses."""

    ACCEPTED = ("0", "-1", "+1", "0.5", ".5", "5.", "1e3", "1.5E-3")
    REFUSED = (
        "",
        "abc",
        "1,5",
        "--1",
        "1e",
        "inf",
        "nan",
        " 5 ",
        "1_0",
        "\t2",
        "5\n",
        "\u0661",
    )

    @pytest.fixture(scope="class")
    def pattern(self) -> str:
        published: str = gen._CURVE_SCHEMA["propertyNames"]["pattern"]
        return published

    @pytest.mark.parametrize("key", ACCEPTED)
    def test_the_pattern_accepts_a_spelling_the_write_path_reads(
        self, pattern: str, key: str
    ) -> None:
        assert is_breakpoint(key)
        assert re.match(pattern, key), key

    @pytest.mark.parametrize("key", REFUSED)
    def test_the_pattern_refuses_a_spelling_the_write_path_refuses(
        self, pattern: str, key: str
    ) -> None:
        # `5\n` is the trap: Python's `$` also matches before a trailing
        # newline, so a validator built on Python's `re` - which is what most
        # JSON Schema libraries for Python use - would pass a key the API then
        # refuses. The pattern has to close itself without relying on `$`.
        assert not is_breakpoint(key)
        assert not re.match(pattern, key), key
