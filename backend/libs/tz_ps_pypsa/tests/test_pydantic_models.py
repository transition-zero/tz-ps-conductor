"""Tests for the registry -> Pydantic projection and the generated models.

Two layers: emission rules of ``ci_scripts/generate_pydantic_models.py``
(loaded by file path, like the OpenAPI projection tests), and behaviour of
the committed generated package (``tz_ps_pypsa.models``), which is
what #8's PyPSA <-> Network conversion will build on.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from collections.abc import Callable
from math import inf
from pathlib import Path
from types import ModuleType
from typing import Any

import numpy as np
import pytest
from pydantic import TypeAdapter, ValidationError
from tz_ps_models.component import ComponentKey
from tz_ps_models.parameter import Parameter, SeriesSupport, ValueKind
from tz_ps_pypsa.models import (
    Bus,
    Component,
    Generator,
    Line,
    Link,
    Process,
    Transformer,
    TransformerType,
)
from tz_ps_pypsa.registry import Attribute


def _held(value: object) -> object:
    """An array as a tuple of floats, to compare with a tuple."""
    if isinstance(value, np.ndarray):
        return tuple(value.tolist())
    return value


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

    def test_static_field_is_float_whatever_its_default(self, registry_row: Row) -> None:
        widget = gen.build(_registry(registry_row))["widget.py"]
        assert "p_init: float | None" in widget
        assert "e_sum_min: float | None" in widget
        assert "ExtendedFloat" not in widget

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

    @pytest.mark.parametrize("unit", ["", "n/a", " n/a ", "nan"])
    def test_a_unit_that_names_none_is_not_emitted(self, registry_row: Row, unit: str) -> None:
        registry = _registry(registry_row)
        registry["components"]["Widget"]["attributes"].append(
            registry_row(attribute="v_nom", unit=unit)
        )
        init = gen.build(registry)["__init__.py"]
        entry = init.split('name="v_nom",')[1].split("),")[0]
        assert "is_output_field" in entry
        assert "unit=" not in entry

    def test_a_unit_is_emitted_and_left_out_of_the_descriptions(self, registry_row: Row) -> None:
        registry = _registry(registry_row)
        registry["components"]["Widget"]["attributes"].append(
            registry_row(attribute="v_nom", unit="kV", description="Nominal voltage.")
        )
        files = gen.build(registry)
        assert 'unit="kV"' in files["__init__.py"]
        assert "[kV]" not in files["__init__.py"]
        assert "[kV]" not in files["widget.py"]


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

    def test_a_string_encoding_loads_as_a_float_and_writes_as_the_string(self) -> None:
        bus = Bus(name="b", v_mag_pu_max="Infinity")  # type: ignore[arg-type]
        assert bus.v_mag_pu_max == inf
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
        b = Bus(name="b", v_mag_pu_max="Infinity", v_mag_pu_min=-inf, v_nom=123)  # type: ignore[arg-type]
        b_metadata = b.metadata
        assert b_metadata["v_mag_pu_max"] == inf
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

    @staticmethod
    def _with_piecewise(registry_row: Row) -> dict[str, Any]:
        registry = _registry(registry_row)
        registry["components"]["Widget"]["attributes"].append(
            registry_row(
                attribute="marginal_cost",
                type="static or piecewise or series",
                default="0.",
            )
        )
        return registry

    def test_series_capable_field_emitted_as_classvar(self, registry_row: Row) -> None:
        widget = gen.build(self._with_series(registry_row))["widget.py"]
        assert 'series_fields: ClassVar[frozenset[str]] = frozenset({"p_max_pu"})' in widget
        assert "from typing import ClassVar, Literal" in widget

    def test_piecewise_token_emits_a_series_capable_field(self, registry_row: Row) -> None:
        widget = gen.build(self._with_piecewise(registry_row))["widget.py"]
        assert 'series_fields: ClassVar[frozenset[str]] = frozenset({"marginal_cost"})' in widget
        assert "marginal_cost: float | FloatArray | None" in widget

    def test_piecewise_token_description_names_the_series_option(self, registry_row: Row) -> None:
        # Asserted on the function, not the emitted file: a field description is
        # wrapped into several string literals and the wrap point moves with the
        # length of the text before it, so no phrase is reliably contiguous there.
        attr = Attribute.parse_row(registry_row(type="static or piecewise or series"))
        assert "per-timestep series with one value per timestep" in gen._description(attr)

    def test_piecewise_token_projected_into_component_type_entry(self, registry_row: Row) -> None:
        init = gen.build(self._with_piecewise(registry_row))["__init__.py"]
        assert 'name="marginal_cost"' in init
        assert "value_type=ValueType.FLOAT" in init
        assert "series_support=SeriesSupport.OPTIONAL" in init

    def test_series_capability_projected_into_component_type_entry(self, registry_row: Row) -> None:
        init = gen.build(self._with_series(registry_row))["__init__.py"]
        assert "parameter_types=(" in init
        assert 'name="p_max_pu"' in init
        assert "value_type=ValueType.FLOAT" in init
        assert "series_support=SeriesSupport.OPTIONAL" in init

    def test_two_component_types_may_declare_different_capability(self, registry_row: Row) -> None:
        """PyPSA 1.3.0 makes Transformer.phase_shift series-capable while
        TransformerType.phase_shift stays static, so one name carries two
        capabilities. Each component type declares its own; only the value type
        has to agree across the framework."""
        registry = _registry(registry_row)
        registry["components"]["Widget"]["attributes"].append(
            registry_row(attribute="phase_shift", type="static or series", default="0")
        )
        registry["components"]["Gadget"] = {
            "list_name": "gadgets",
            "description": "A catalogue row, not a network component",
            "attributes": [
                registry_row(
                    attribute="name",
                    type="string",
                    unit="",
                    default="",
                    status="Input (required)",
                ),
                registry_row(attribute="phase_shift", type="float", default="0"),
            ],
        }

        # Generating at all is half the behaviour: two component types disagreeing
        # about capability for one attribute name must not refuse the whole
        # projection.
        init = gen.build(registry)["__init__.py"]

        assert init.count('name="phase_shift"') == 2
        # NONE is the emitter's default and is left off, so the capable one is
        # the only entry that names a support level.
        assert init.count("series_support=SeriesSupport.OPTIONAL") == 1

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


_COMMITMENT_COSTS = pytest.mark.parametrize(
    ("model_cls", "required", "attribute"),
    [
        pytest.param(model_cls, required, attribute, id=f"{model_cls.__name__}-{attribute}")
        for model_cls, required in (
            (Generator, {"bus": "b"}),
            (Link, {"bus0": "a", "bus1": "b"}),
            (Process, {"bus0": "a", "bus1": "b"}),
        )
        for attribute in ("start_up_cost", "shut_down_cost")
    ],
)


class TestSeriesCapability:
    """The committed models and the framework's component types carry capability."""

    def test_generator_series_capable_fields(self) -> None:
        assert "p_max_pu" in Generator.series_fields
        assert "marginal_cost" in Generator.series_fields
        assert "p_nom" not in Generator.series_fields

    @_COMMITMENT_COSTS
    def test_a_commitment_cost_may_be_set_per_timestep(
        self, model_cls: type[Any], required: dict[str, str], attribute: str
    ) -> None:
        from tz_ps_pypsa import models

        component_type = next(ct for ct in models.component_types if ct.name == model_cls.__name__)
        parameter_type = next(pt for pt in component_type.parameter_types if pt.name == attribute)
        assert parameter_type.series_support is SeriesSupport.OPTIONAL

        component = model_cls(name="unit", **required)
        setattr(component, attribute, (100.0, 200.0, 400.0))

        assert _held(getattr(component, attribute)) == (100.0, 200.0, 400.0)

    @_COMMITMENT_COSTS
    def test_a_commitment_cost_still_accepts_a_constant(
        self, model_cls: type[Any], required: dict[str, str], attribute: str
    ) -> None:
        component = model_cls(name="unit", **required, **{attribute: 150.0})

        assert getattr(component, attribute) == 150.0

    def test_an_expanded_port_of_a_retyped_base_stays_series_capable(self) -> None:
        # Link.efficiency and Process.rate1 are the bases every expanded port
        # clones from, and 1.3.0 retyped both. A port attribute is series-capable
        # exactly when its base is, so losing the base would strip capability
        # from an unbounded family no `series_fields` set can name.
        assert Link.can_hold_series("efficiency2")
        assert Process.can_hold_series("rate2")

    def test_an_expanded_port_is_scaled_by_whatever_its_base_is(self) -> None:
        # A curve on a per-unit axis is scaled by the component's nominal
        # capacity, and PyPSA folds a suffixed name onto its base to find that
        # axis. Without the fold the capacity reads as None, so the network
        # validator finds nothing to check and an extendable component saves a
        # curve that cannot be exported.
        assert Link.find_scaling_capacity("efficiency2") == "p_nom"
        assert Process.find_scaling_capacity("rate2") == "p_nom"
        assert Link.find_scaling_capacity("bus2") is None

    def test_a_conversion_curve_is_declared_as_keeping_one_sign(self) -> None:
        # PyPSA refuses a rate or efficiency curve that crosses zero, and it
        # applies that to an expanded port as it does to the base.
        assert Link.has_one_sign_rule("efficiency")
        assert Link.has_one_sign_rule("efficiency2")
        assert Process.has_one_sign_rule("rate2")
        # A cost may legitimately go negative, so no such rule applies to it.
        assert not Link.has_one_sign_rule("marginal_cost")
        assert not Generator.has_one_sign_rule("capital_cost")

    def test_phase_shift_is_series_capable_on_the_component_not_the_catalogue(self) -> None:
        # PyPSA 1.3.0 lets the optimiser re-tap a transformer per snapshot, so a
        # Transformer's phase shift may be a series. A TransformerType is a
        # standard-type catalogue row with nowhere to put one, and PyPSA still
        # types it as a plain float.
        assert "phase_shift" in Transformer.series_fields
        assert "phase_shift" not in TransformerType.series_fields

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

    # Drift between the committed models and the registry is checked by
    # backend/tests/test_generate_pydantic_models.py, not here, to keep this
    # member suite free of a ruff/subprocess dependency.


class TestACurveOnAGeneratedModel:
    """A curve is written as a mapping of x to y, and kept as a Parameter.

    It cannot live on the component field the way a series does: a field holds
    one sequence, and a curve is two. So the mapping is an input form, converted
    on the way in, and the field is left empty.
    """

    def test_a_curve_capable_attribute_accepts_a_mapping(self) -> None:
        link = Link(
            name="ccgt",
            bus0="gas",
            bus1="elec",
            p_nom=100,
            efficiency={0.0: 0.0, 0.5: 0.50, 1.0: 0.60},
        )

        curve = next(p for p in link.parameters if p.attribute == "efficiency")
        assert curve.value_kind is ValueKind.CURVE
        assert _held(curve.x_values) == (0.0, 0.5, 1.0)
        assert _held(curve.values) == (0.0, 0.50, 0.60)

    def test_the_field_is_left_empty(self) -> None:
        link = Link(
            name="ccgt", bus0="gas", bus1="elec", p_nom=100, efficiency={0.0: 0.0, 1.0: 0.60}
        )

        assert link.efficiency is None

    def test_capital_cost_takes_one_though_its_token_says_float(self) -> None:
        # piecewise.csv is the list of curve-capable attributes, not the type
        # token: every capital_cost keeps the token `float` upstream.
        generator = Generator(name="wind", bus="z1", capital_cost={0.0: 0.0, 500.0: 400_000.0})

        assert generator.parameters[0].value_kind is ValueKind.CURVE

    def test_an_attribute_that_takes_no_curve_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="p_max_pu.*not curve-capable"):
            # p_max_pu takes a series, not a curve, so its annotation is not
            # widened and the type checker refuses the mapping too.
            Generator(name="wind", bus="z1", p_max_pu={0.0: 0.0, 1.0: 1.0})  # type: ignore[arg-type]

    def test_a_component_with_no_curves_at_all_refuses_one(self) -> None:
        with pytest.raises(ValidationError, match="not curve-capable"):
            Bus(name="z1", v_nom={0.0: 0.0, 1.0: 400.0})  # type: ignore[arg-type]

    def test_an_expanded_port_takes_a_curve_when_its_base_does(self) -> None:
        # efficiency2 is grown per network instance, so no fixed set lists it.
        link = Link(
            name="three_port",
            bus0="a",
            bus1="b",
            bus2="c",
            p_nom=100,
            efficiency2={0.0: 0.0, 1.0: 0.55},
        )

        curve = next(p for p in link.parameters if p.attribute == "efficiency2")
        assert curve.value_kind is ValueKind.CURVE

    def test_one_breakpoint_written_twice_is_refused(self) -> None:
        # A JSON object may carry "0" and "0.0" as separate members, which name
        # the same breakpoint. Pydantic coerces the declared field's keys to
        # float before the curve is lifted, so without a check on the raw
        # mapping one y value silently overwrites the other.
        written = json.loads(
            '{"name": "wind", "bus": "z1", "capital_cost": {"0": 0.0, "0.0": 9.0, "500": 4.0}}'
        )

        with pytest.raises(ValidationError, match="capital_cost.*written twice"):
            Generator.model_validate(written)

    def test_one_breakpoint_written_twice_on_an_expanded_port_is_refused(self) -> None:
        written = json.loads(
            '{"name": "l", "bus0": "a", "bus1": "b",'
            ' "efficiency2": {"0": 0.1, "0.0": 0.9, "1": 0.6}}'
        )

        with pytest.raises(ValidationError, match="efficiency2.*written twice"):
            Link.model_validate(written)

    @pytest.mark.parametrize("key", [" 5 ", "1_0", "\t2", "5\n"])
    def test_a_breakpoint_the_contract_does_not_publish_is_refused(self, key: str) -> None:
        # Pydantic keeps all-string keys as written, so the breakpoint guard is what
        # holds them to the published key pattern. Pydantic's own float coercion would
        # read surrounding whitespace, and read "1_0" as 10.0.
        spelling = json.dumps(key)
        written = json.loads(
            f'{{"name": "g", "bus": "b", "capital_cost": {{{spelling}: 0.0, "500": 1.0}}}}'
        )

        with pytest.raises(ValidationError, match="not all numbers"):
            Generator.model_validate(written)

    @pytest.mark.parametrize("key", [" 5 ", "1_0", "\u0661"])
    def test_assigning_a_breakpoint_the_contract_refuses_is_refused(self, key: str) -> None:
        # Assignment does not pass through pydantic's key coercion, so it is the
        # write path that has to hold the grammar itself. An Arabic-Indic digit
        # is the trap: `float` reads it and Python's `\\d` matches it.
        generator = Generator(name="g", bus="b")

        with pytest.raises(ValueError, match="not all numbers"):
            generator.capital_cost = {key: 0.0, "500": 1.0}

    def test_a_repeated_breakpoint_carrying_unlike_values_is_refused(self) -> None:
        # Sorting the (x, y) pairs compares the y values wherever two x values
        # tie, so unlike types there raised a raw TypeError out of the model.
        with pytest.raises(ValidationError):
            Link.model_validate(
                {
                    "name": "l",
                    "bus0": "a",
                    "bus1": "b",
                    "efficiency2": {0.0: 0.1, "0.0": "n/a", 1.0: 0.6},
                }
            )

    def test_assigning_a_series_over_a_curve_is_refused(self) -> None:
        # The same refusal `set_parameter` gives. One slot holds one of them, so
        # without this the assignment drops the curve and says nothing.
        generator = Generator(name="g", bus="b", capital_cost={0.0: 0.0, 500.0: 4.0})

        with pytest.raises(ValueError, match="already holds a curve"):
            generator.capital_cost = [1.0, 2.0]  # type: ignore[assignment]

    def test_assigning_a_scalar_over_a_curve_is_refused(self) -> None:
        generator = Generator(name="g", bus="b", capital_cost={0.0: 0.0, 500.0: 4.0})

        with pytest.raises(ValueError, match="already holds a curve"):
            generator.capital_cost = 7.0

    def test_copying_a_scalar_over_a_curve_is_refused(self) -> None:
        # `model_copy(update=...)` writes through the same assignment path.
        generator = Generator(name="g", bus="b", capital_cost={0.0: 0.0, 500.0: 4.0})

        with pytest.raises(ValueError, match="already holds a curve"):
            generator.model_copy(update={"capital_cost": 7.0})

    def test_assigning_a_curve_over_a_curve_replaces_it(self) -> None:
        generator = Generator(name="g", bus="b", capital_cost={0.0: 0.0, 500.0: 4.0})

        generator.capital_cost = {0.0: 0.0, 900.0: 9.0}

        curve = generator.find_parameter("capital_cost")
        assert curve is not None
        assert _held(curve.x_values) == (0.0, 900.0)

    def test_a_curve_and_a_scalar_do_not_share_an_attribute(self) -> None:
        link = Link(name="ccgt", bus0="gas", bus1="elec", p_nom=100, efficiency=0.6)
        link.set_parameter(
            Parameter(
                attribute="efficiency",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(0.0, 0.6),
            )
        )

        assert link.efficiency is None
        assert len([p for p in link.parameters if p.attribute == "efficiency"]) == 1


class TestEveryWritePathHoldsACurve:
    """Construction is one of three ways a value reaches an attribute.

    Assignment and ``model_copy(update=...)`` are the other two, and
    `backend/CLAUDE.md` names ``model_copy(update=...)`` as the way to update a
    frozen model.
    """

    def test_assignment_holds_the_curve(self) -> None:
        link = Link(name="x", bus0="a", bus1="b")

        link.efficiency = {0.0: 0.0, 1.0: 0.6}

        curve = link.find_parameter("efficiency")
        assert curve is not None
        assert curve.value_kind is ValueKind.CURVE
        assert _held(curve.x_values) == (0.0, 1.0)

    def test_model_copy_holds_the_curve(self) -> None:
        copied = Link(name="y", bus0="a", bus1="b").model_copy(
            update={"efficiency": {0.0: 0.0, 1.0: 0.6}}
        )

        curve = copied.find_parameter("efficiency")
        assert curve is not None
        assert curve.value_kind is ValueKind.CURVE

    def test_assigning_a_curve_to_an_attribute_that_takes_none_is_refused(self) -> None:
        generator = Generator(name="g", bus="b")

        with pytest.raises(ValueError, match="not curve-capable"):
            generator.p_max_pu = {0.0: 0.0, 1.0: 1.0}  # type: ignore[assignment]

    def test_set_parameter_refuses_a_curve_the_attribute_cannot_hold(self) -> None:
        generator = Generator(name="g", bus="b")

        with pytest.raises(ValueError, match="not curve-capable"):
            generator.set_parameter(
                Parameter(
                    attribute="p_max_pu",
                    value_kind=ValueKind.CURVE,
                    x_values=(0.0, 1.0),
                    values=(0.0, 1.0),
                )
            )


class TestACurveOnAnExpandedPort:
    """An expanded port attribute is an extra, not a declared field, so clearing
    it has to keep pydantic's own bookkeeping consistent."""

    def _link(self) -> Link:
        return Link(
            name="l",
            bus0="a",
            bus1="b",
            bus2="c",
            p_nom=100,
            efficiency2={0.0: 0.0, 1.0: 0.6},
        )

    def test_the_component_still_reports_its_metadata(self) -> None:
        assert "efficiency2" not in self._link().metadata

    def test_the_component_still_compares_equal_to_itself(self) -> None:
        assert self._link() == self._link()

    def test_the_wire_body_carries_the_curve(self) -> None:
        # A curve is written in the component body, so it has to come back in
        # one: a body read back must be a body that can be sent again.
        assert self._link().serialize_write_body()["efficiency2"] == {0.0: 0.0, 1.0: 0.6}


class TestACurveDeclaredOnAPortFamily:
    """`piecewise.csv` names the family, `rate`, and Process has no field of that
    name. Its fields are `rate0` and `rate1`, and higher ports expand from
    `rate1`. All three take a curve upstream.
    """

    def test_the_numbered_fields_of_the_family_take_a_curve(self) -> None:
        assert Process.can_hold_curve("rate0")
        assert Process.can_hold_curve("rate1")

    def test_an_expanded_port_of_the_family_takes_a_curve(self) -> None:
        assert Process.can_hold_curve("rate2")

    def test_a_curve_can_be_written_to_one(self) -> None:
        process = Process(name="p", bus0="a", bus1="b", p_nom=100, rate1={0.0: 0.0, 1.0: 0.9})

        curve = process.find_parameter("rate1")
        assert curve is not None
        assert curve.value_kind is ValueKind.CURVE

    def test_the_family_name_itself_is_not_a_field(self) -> None:
        # Guards the fix: `rate` must not be emitted as though it were writable.
        assert "rate" not in Process.model_fields
        assert "rate" not in Process.curve_fields


class TestAMappingThatIsNotACurve:
    def test_a_non_numeric_key_is_refused_by_name(self) -> None:
        # An expanded port has no annotation to coerce the keys, so this is the
        # path where a raw float() conversion message could reach a caller.
        with pytest.raises(ValidationError, match="efficiency2"):
            Link(name="x", bus0="a", bus1="b", bus2="c", efficiency2={"a": 0.0, "b": 0.6})


class TestTheWireBodyRoundTripsACurve:
    def test_a_declared_attribute_carries_its_curve(self) -> None:
        link = Link(
            name="ccgt",
            bus0="gas",
            bus1="elec",
            p_nom=100,
            efficiency={0.0: 0.0, 0.5: 0.5, 1.0: 0.6},
        )

        assert link.serialize_write_body()["efficiency"] == {0.0: 0.0, 0.5: 0.5, 1.0: 0.6}

    def test_the_body_it_produces_can_be_sent_again(self) -> None:
        original = Link(
            name="ccgt", bus0="gas", bus1="elec", p_nom=100, efficiency={0.0: 0.0, 1.0: 0.6}
        )

        assert Link(**original.serialize_write_body()) == original


class TestACurveIsNotDisplacedBySurprise:
    def test_a_series_does_not_silently_replace_a_curve(self) -> None:
        # Both live in one slot, so one displaces the other. Doing that without
        # a word is the silent loss this whole feature exists to prevent.
        generator = Generator(name="g", bus="b", marginal_cost={0.0: 0.0, 1.0: 75.0})

        with pytest.raises(ValueError, match="already holds a curve"):
            generator.set_parameter(
                Parameter(attribute="marginal_cost", values=(1.0, 2.0)),
                check_capability=False,
            )


class TestTheOrderOfAWrittenCurve:
    """A JSON object's member order carries no meaning, so a proxy or a
    serializer may reorder one. The breakpoints are sorted on the way in, and
    the order they arrive in does not decide whether the curve is valid.
    """

    def test_a_curve_given_out_of_order_is_sorted(self) -> None:
        generator = Generator(name="g", bus="b", capital_cost={"1": 75.0, "0": 0.0})

        curve = generator.find_parameter("capital_cost")
        assert curve is not None
        assert _held(curve.x_values) == (0.0, 1.0)
        assert _held(curve.values) == (0.0, 75.0)

    def test_integer_keys_become_float_breakpoints(self) -> None:
        generator = Generator(name="g", bus="b", capital_cost={0: 0.0, 500: 400.0})

        curve = generator.find_parameter("capital_cost")
        assert curve is not None
        # (0, 500) == (0.0, 500.0), so the values alone would pass with integer keys.
        assert _held(curve.x_values) == (0.0, 500.0)
        assert curve.x_values.dtype == np.float64

    def test_the_pairing_survives_the_sort(self) -> None:
        generator = Generator(
            name="g",
            bus="b",
            capital_cost={"1.0": 75.0, "0.5": 30.0, "0.0": 0.0},
        )

        curve = generator.find_parameter("capital_cost")
        assert curve is not None
        assert dict(zip(curve.x_values, curve.values, strict=True)) == {
            0.0: 0.0,
            0.5: 30.0,
            1.0: 75.0,
        }

    def test_a_repeated_breakpoint_is_still_refused(self) -> None:
        # Sorting cannot make two points at one x into a line.
        with pytest.raises(ValidationError, match="written twice"):
            Link(
                name="l",
                bus0="a",
                bus1="b",
                bus2="c",
                efficiency2={0.0: 0.0, 1.0: 0.5, "1.0": 0.9},
            )
