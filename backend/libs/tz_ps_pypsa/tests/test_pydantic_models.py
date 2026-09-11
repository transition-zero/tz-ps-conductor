"""Tests for the registry -> Pydantic projection and the generated models.

Two layers: emission rules of ``ci_scripts/generate_pydantic_models.py``
(loaded by file path, like the OpenAPI projection tests), and behaviour of
the committed generated package (``tz_ps_pypsa.models``), which is
what #8's PyPSA <-> Network conversion will build on.
"""

from __future__ import annotations

import importlib.util
import sys
from collections.abc import Callable
from math import inf
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError
from tz_ps_models.component import ComponentKey
from tz_ps_models.parameter import SeriesSupport
from tz_ps_pypsa.models import Bus, Component, Generator, Line, Transformer

Row = Callable[..., dict[str, str]]


def _load_generator() -> ModuleType:
    # This test lives in the tz_ps_pypsa member (libs/tz_ps_pypsa/tests/); the
    # generator it exercises stays at the backend/ level (workspace tooling that
    # writes into this library). parents[3] is backend/, four levels up.
    path = Path(__file__).parents[3] / "ci_scripts" / "generate_pydantic_models.py"
    spec = importlib.util.spec_from_file_location("generate_pydantic_models", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


gen = _load_generator()


def _registry(row: Row, list_name: str = "widgets") -> dict[str, Any]:
    return {
        "source": {"repository": "PyPSA/PyPSA", "tag": "vX", "pypsa_version": "X"},
        "content_hash": "sha256:test",
        "components": {
            "Widget": {
                "list_name": list_name,
                "description": "My First Test Widgets",
                "attributes": [
                    row(
                        attribute="name",
                        type="string",
                        unit="",
                        default="",
                        status="Input (required)",
                    ),
                    row(attribute="model", status=" Input (required)", type="string", default="t"),
                    row(attribute="p_init", type="static", default=""),
                    row(attribute="e_sum_min", type="float", default="-inf"),
                    row(attribute="p", type="series", status="Output"),
                ],
            }
        },
    }


class TestGeneratorEmission:
    def test_module_set(self, registry_row: Row) -> None:
        files = gen.build(_registry(registry_row))
        assert set(files) == {"widget.py", "__init__.py"}

    def test_registry_defaults_are_not_pydantic_defaults(self, registry_row: Row) -> None:
        """The sparse principle: defaults are documentation, never values."""
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert '"registry_default": "t"' in widget
        assert "default=None" in widget
        assert 'default="t"' not in widget

    def test_static_field_is_float_and_non_finite_uses_extended_float(
        self, registry_row: Row
    ) -> None:
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert "p_init: float | None" in widget
        assert "e_sum_min: ExtendedFloat | None" in widget

    def test_output_fields_never_emitted(self, registry_row: Row) -> None:
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert "\n    p:" not in widget

    def test_discriminator_literal_after_name(self, registry_row: Row) -> None:
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert 'component_type: Literal["Widget"] = "Widget"' in widget

    def test_union_in_init(self, registry_row: Row) -> None:
        init = gen.build(_registry(registry_row))["__init__.py"]
        assert 'Field(discriminator="component_type")' in init
        assert "Component: TypeAlias" in init

    def test_discriminator_emitted_without_name_input(self, registry_row: Row) -> None:
        """A type with no `name` input still gets its Literal discriminator."""
        registry = _registry(registry_row)
        attributes = registry["components"]["Widget"]["attributes"]
        registry["components"]["Widget"]["attributes"] = [
            row for row in attributes if row["attribute"] != "name"
        ]
        widget = gen.build(registry)["widget.py"]
        assert 'component_type: Literal["Widget"] = "Widget"' in widget


class TestGeneratedModels:
    def test_serialize_write_body_is_sparse_plus_identity(self) -> None:
        g = Generator(name="gen_1", bus="zone_1", p_nom=2000)
        assert g.serialize_write_body() == {
            "name": "gen_1",
            "component_type": "Generator",
            "bus": "zone_1",
            "p_nom": 2000.0,
        }

    def test_explicit_none_is_omitted_from_wire(self) -> None:
        """Write bodies have no nullable fields: set-to-None means not set."""
        g = Generator(name="gen_1", bus="zone_1", p_nom=None)
        assert "p_nom" not in g.serialize_write_body()

    def test_unknown_attribute_rejected(self) -> None:
        with pytest.raises(ValidationError):
            Bus(name="b", p_nomm=5)  # type: ignore[call-arg]

    def test_extended_float_accepts_string_encodings(self) -> None:
        bus = Bus(name="b", v_mag_pu_max="Infinity")
        assert bus.serialize_write_body()["v_mag_pu_max"] == "Infinity"

    def test_union_discriminates_on_component_type(self) -> None:
        adapter: TypeAdapter[Component] = TypeAdapter(Component)
        parsed = adapter.validate_python({"name": "zone_1", "component_type": "Bus"})
        assert isinstance(parsed, Bus)

    def test_required_with_default_is_omittable(self) -> None:
        """`model`/`x`/`r` are Input (required) with registry defaults: PyPSA
        fills them on add, so the write model must not demand them --
        example-1 adds its line with only x and s_nom."""
        t = Transformer(name="t1", bus0="a", bus1="b")
        assert t.serialize_write_body() == {
            "name": "t1",
            "component_type": "Transformer",
            "bus0": "a",
            "bus1": "b",
        }

    def test_required_without_default_is_enforced(self) -> None:
        with pytest.raises(ValidationError, match="bus1"):
            Transformer(name="t1", bus0="a")  # type: ignore[call-arg]

    def test_metadata_is_populated(self) -> None:
        b = Bus(name="b", v_mag_pu_max="Infinity", v_mag_pu_min=-inf, v_nom=123)
        b_metadata = b.metadata
        assert b_metadata["v_mag_pu_max"] == "Infinity"
        assert b_metadata["v_mag_pu_min"] == -inf
        assert b_metadata["v_nom"] == 123
        assert "name" not in b_metadata
        assert "component_type" not in b_metadata


class TestDerivedTypeMetadata:
    def test_bus_metadata_contains_set_fields(self) -> None:
        b = Bus(name="b", v_nom=110.0, carrier="AC")
        assert b.metadata["v_nom"] == 110.0
        assert b.metadata["carrier"] == "AC"

    def test_bus_metadata_excludes_unset_fields(self) -> None:
        b = Bus(name="b", v_nom=110.0)
        assert "carrier" not in b.metadata

    def test_bus_metadata_excludes_name(self) -> None:
        b = Bus(name="b", v_nom=110.0)
        assert "name" not in b.metadata

    def test_bus_metadata_excludes_component_type_when_using_default(self) -> None:
        b = Bus(name="b", v_nom=110.0)
        assert "component_type" not in b.metadata

    def test_bus_component_key(self) -> None:
        b = Bus(name="zone_1")
        assert b.component_key == ComponentKey(name="zone_1", component_type="Bus")

    def test_generator_metadata_contains_float_and_str_fields(self) -> None:
        g = Generator(name="gen_1", bus="zone_1", p_nom=2000.0, marginal_cost=10.0)
        assert g.metadata["p_nom"] == 2000.0
        assert g.metadata["marginal_cost"] == 10.0
        assert g.metadata["bus"] == "zone_1"

    def test_generator_metadata_contains_bool_fields(self) -> None:
        g = Generator(name="gen_1", bus="zone_1", active=False, committable=True)
        assert g.metadata["active"] is False
        assert g.metadata["committable"] is True
        assert isinstance(g.metadata["active"], bool)

    def test_generator_metadata_excludes_unset_fields(self) -> None:
        g = Generator(name="gen_1", bus="zone_1", p_nom=500.0)
        assert "marginal_cost" not in g.metadata
        assert "carrier" not in g.metadata

    def test_generator_metadata_excludes_name(self) -> None:
        g = Generator(name="gen_1", bus="zone_1")
        assert "name" not in g.metadata

    def test_generator_metadata_excludes_component_type_when_using_default(self) -> None:
        g = Generator(name="gen_1", bus="zone_1")
        assert "component_type" not in g.metadata

    def test_generator_component_key(self) -> None:
        g = Generator(name="gen_1", bus="zone_1")
        assert g.component_key == ComponentKey(name="gen_1", component_type="Generator")

    def test_line_component_key(self) -> None:
        line = Line(name="line_1", bus0="zone_1", bus1="zone_2")
        assert line.component_key == ComponentKey(name="line_1", component_type="Line")

    def test_metadata_consistent_with_serialize_write_body(self) -> None:
        b = Bus(name="b", v_nom=110.0, carrier="AC")
        wire = b.serialize_write_body()
        for key, value in b.metadata.items():
            assert wire[key] == value

    def test_generator_metadata_consistent_with_serialize_write_body(self) -> None:
        g = Generator(name="gen_1", bus="zone_1", p_nom=2000.0, marginal_cost=10.0)
        wire = g.serialize_write_body()
        for key, value in g.metadata.items():
            assert wire[key] == value


class TestSeriesFieldEmission:
    """The generator projects `static or series` inputs into series capability."""

    @staticmethod
    def _with_series(registry_row: Row) -> dict[str, Any]:
        registry = _registry(registry_row)
        registry["components"]["Widget"]["attributes"].append(
            registry_row(attribute="p_max_pu", type="static or series", default="1")
        )
        return registry

    def test_series_capable_field_emitted_as_classvar(self, registry_row: Row) -> None:
        widget = gen.build(self._with_series(registry_row))["widget.py"]
        assert 'series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})' in widget
        assert "from typing import ClassVar, Literal" in widget

    def test_series_capability_projected_into_component_type_entry(self, registry_row: Row) -> None:
        init = gen.build(self._with_series(registry_row))["__init__.py"]
        assert "parameter_types=(" in init
        assert 'name="p_max_pu"' in init
        assert "value_type=ValueType.FLOAT" in init
        assert "series_support=SeriesSupport.OPTIONAL" in init

    def test_no_series_fields_when_no_capable_attribute(self, registry_row: Row) -> None:
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert "series_fields" not in widget  # inherits the empty base ClassVar

    def test_identity_fields_are_not_parameter_types(self, registry_row: Row) -> None:
        # name/component_type are the component's identity, not parameters.
        init = gen.build(self._with_series(registry_row))["__init__.py"]
        assert 'name="name"' not in init
        assert 'name="component_type"' not in init

    def test_output_attributes_become_parameter_types(self, registry_row: Row) -> None:
        # outputs exist in the metamodel (is_output_field=True) but are not imported.
        init = gen.build(self._with_series(registry_row))["__init__.py"]
        assert 'name="p"' in init  # Widget's `p` is an Output series
        assert "is_output_field=True" in init

    def test_conflicting_parameter_type_definitions_are_rejected(self, registry_row: Row) -> None:
        # ParameterType is framework-level: a shared name must agree everywhere.
        registry = _registry(registry_row)
        registry["components"]["Gadget"] = {
            "list_name": "gadgets",
            "description": "Gadget",
            "attributes": [
                registry_row(
                    attribute="name", type="string", status="Input (required)", default=""
                ),
                # Widget defines e_sum_min as a float; here it is a string -> conflict.
                registry_row(attribute="e_sum_min", type="string", default=""),
            ],
        }
        with pytest.raises(ValueError, match="conflicting"):
            gen.build(registry)

    def test_same_parameter_name_may_be_input_or_output(self, registry_row: Row) -> None:
        # A parameter can be an input on one component and an output on another
        # (e.g. PyPSA `control`): only its type and series-capability must agree,
        # not its input/output status.
        registry = _registry(registry_row)
        registry["components"]["Gadget"] = {
            "list_name": "gadgets",
            "description": "Gadget",
            "attributes": [
                registry_row(
                    attribute="name", type="string", status="Input (required)", default=""
                ),
                registry_row(attribute="e_sum_min", type="float", status="Output", default="-inf"),
            ],
        }
        assert "gadget.py" in gen.build(registry)  # must not raise


class TestSeriesCapability:
    """The committed models and the framework's component types carry capability."""

    def test_generator_series_capable_fields(self) -> None:
        assert "p_max_pu" in Generator.series_fields
        assert "marginal_cost" in Generator.series_fields
        assert "p_nom" not in Generator.series_fields

    def test_bus_v_nom_is_static_only(self) -> None:
        # v_nom is a static-only field; only genuinely static-or-series inputs
        # (e.g. v_mag_pu_set) are capable.
        assert "v_nom" not in Bus.series_fields
        assert "v_mag_pu_set" in Bus.series_fields

    def test_component_type_and_model_capability_agree(self) -> None:
        from tz_ps_pypsa import models

        for component_type in models.component_types:
            model_cls = getattr(models, component_type.name)
            assert component_type.series_fields == model_cls.series_fields

    def test_generator_has_output_parameter_types_excluded_from_series(self) -> None:
        from tz_ps_pypsa import models

        generator = next(ct for ct in models.component_types if ct.name == "Generator")
        assert any(pt.is_output_field for pt in generator.parameter_types)  # e.g. `p`
        # no output parameter is series-importable
        assert not any(
            pt.name in generator.series_fields
            for pt in generator.parameter_types
            if pt.is_output_field
        )

    def test_output_series_are_marked_series_capable(self) -> None:
        from tz_ps_pypsa import models

        generator = next(ct for ct in models.component_types if ct.name == "Generator")
        p = next(pt for pt in generator.parameter_types if pt.name == "p")
        assert p.is_output_field is True
        assert p.series_support is SeriesSupport.REQUIRED  # `p` is a per-timestep series
        assert "p" not in generator.series_fields  # ... but never imported

    # Drift between the committed models and the registry (regeneration produces
    # no diff) is gated by `make models-check`, which formats with ruff — not
    # duplicated here to keep this member suite free of a ruff/subprocess
    # dependency.
