"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

import json
import logging
import math
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pypsa
import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentModel, NetworkFileWarning
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus, Generator, Line, Load

from tz_ps_conductor.errors import SourceNameRefusedError
from tz_ps_conductor.network import Network

# Real PyPSA v1.3.0 standard type names, named once so a version rename is a
# single-line change rather than a hunt across every assertion.
STD_LINE = "NAYY 4x50 SE"
STD_TRAFO = "0.25 MVA 10/0.4 kV"


def _pypsa_example_1() -> pypsa.Network:
    n = pypsa.Network(name="PyPSA Example 1")
    n.add("Bus", "zone_1")
    n.add("Bus", "zone_2")
    n.add("Load", "load_1", bus="zone_1", p_set=500)
    n.add("Load", "load_2", bus="zone_2", p_set=1500)
    n.add(
        "Generator",
        "gen_1",
        bus="zone_1",
        p_nom=2000,
        marginal_cost=10,
        marginal_cost_quadratic=0.005,
    )
    n.add(
        "Generator",
        "gen_2",
        bus="zone_2",
        p_nom=2000,
        marginal_cost=13,
        marginal_cost_quadratic=0.01,
    )
    n.add("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


def _validate_example_1(network: Network, solved: bool = False) -> None:
    assert len(network.components) == 7

    buses = network.list_components("Bus")
    assert len(buses) == 2
    assert isinstance(buses[0], Bus)
    assert buses[0].name == "zone_1"
    assert buses[0].metadata == {}
    assert isinstance(buses[1], Bus)
    assert buses[1].name == "zone_2"
    assert buses[1].metadata == {}

    loads = network.list_components("Load")
    assert len(loads) == 2
    assert isinstance(loads[0], Load)
    assert loads[0].name == "load_1"
    assert loads[0].metadata == {"bus": "zone_1", "p_set": 500}
    assert isinstance(loads[1], Load)
    assert loads[1].name == "load_2"
    assert loads[1].metadata == {"bus": "zone_2", "p_set": 1500}

    lines = network.list_components("Line")
    assert len(lines) == 1
    assert isinstance(lines[0], Line)
    assert lines[0].name == "line_1"
    with_carrier = {"carrier": "AC"} if solved else {}
    assert lines[0].metadata == {
        "bus0": "zone_1",
        "bus1": "zone_2",
        **with_carrier,
        "x": 0.01,
        "s_nom": 400,
    }

    generators = network.list_components("Generator")
    assert len(generators) == 2
    assert isinstance(generators[0], Generator)
    assert generators[0].name == "gen_1"
    with_control = {"control": "Slack"} if solved else {}
    assert generators[0].metadata == {
        "bus": "zone_1",
        **with_control,
        "p_nom": 2000,
        "marginal_cost": 10,
        "marginal_cost_quadratic": 0.005,
    }
    assert isinstance(generators[1], Generator)
    assert generators[1].name == "gen_2"
    assert generators[1].metadata == {
        "bus": "zone_2",
        "p_nom": 2000,
        "marginal_cost": 13,
        "marginal_cost_quadratic": 0.01,
    }


def _pypsa_solved_generator() -> pypsa.Network:
    """A network whose generator has an output attribute populated.

    `optimize()` writes the Output-status attributes (`p_nom_opt`, `p`, `mu_*`,
    ...) back onto the static tables. `p_nom_opt` is set directly here so the
    test does not need a solver.
    """
    n = pypsa.Network(name="PyPSA Solved")
    n.add("Bus", "zone_1")
    n.add("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.generators.loc["gen_1", "p_nom_opt"] = 1234.0
    return n


class TestImportPypsaNetwork:
    def test_can_import_example_1(self) -> None:
        pypsa_n = _pypsa_example_1()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)

        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        _validate_example_1(network)

    def test_can_import_example_1_solved(self) -> None:
        pypsa_n = _pypsa_example_1()
        pypsa_n.optimize(include_objective_constant=False)
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)

        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        _validate_example_1(network, solved=True)


class TestImportPypsaNetworkWithANameNoNetworkCanHold:
    @pytest.mark.parametrize(
        ("source_name", "reason"),
        [
            ("Scenario from https://example.org/paper", "may not contain /"),
            ("why?", "may not contain ?"),
            ("run #2", "may not contain #"),
            ("", "name must be non-empty"),
            (" padded", "has leading/trailing whitespace"),
        ],
    )
    def test_the_error_names_the_reason_and_the_way_round_it(
        self, source_name: str, reason: str
    ) -> None:
        with pytest.raises(SourceNameRefusedError) as refused:
            Network.import_network(FRAMEWORK_NAME, pypsa.Network(name=source_name))

        assert reason in str(refused.value)
        assert "pass `name`" in str(refused.value)

    def test_a_given_name_replaces_it(self) -> None:
        imported = Network.import_network(FRAMEWORK_NAME, pypsa.Network(name="a/b"), name="study")

        assert imported.name == "study"

    def test_a_given_name_no_network_can_hold_is_refused_as_before(self) -> None:
        with pytest.raises(ValidationError) as refused:
            Network.import_network(FRAMEWORK_NAME, pypsa.Network(name="study"), name="a/b")

        assert not isinstance(refused.value, SourceNameRefusedError)

    def test_a_file_with_such_a_name_is_refused_the_same_way(self, tmp_path: Path) -> None:
        path = tmp_path / "study.nc"
        pypsa.Network(name="a/b").export_to_netcdf(path)

        with pytest.raises(SourceNameRefusedError, match="may not contain /"):
            Network.load_network_file(FRAMEWORK_NAME, path)

        assert Network.load_network_file(FRAMEWORK_NAME, path, name="study").name == "study"


class TestImportPypsaNetworkUnsupportedComponentType:
    """component_type values with no dedicated pydantic model (i.e. not in the
    generated Component union, and not one of the blacklisted *_types tables)
    should still be read in, falling back to the generic ComponentModel."""

    def test_reads_unsupported_component_type_via_generic_fallback(self) -> None:
        defaults = pd.DataFrame({"default": {"name": "", "foo": 0.0, "bar": "default-bar"}})
        static = pd.DataFrame(
            {
                "foo": {"widget_1": 42.0, "widget_2": 0.0},
                "bar": {"widget_1": "custom", "widget_2": "default-bar"},
            }
        )
        component = SimpleNamespace(empty=False, name="Widget", defaults=defaults, static=static)
        network = SimpleNamespace(name="n", components=[component])

        result = Network.import_network(FRAMEWORK_NAME, network)

        widgets = result.list_components("Widget")
        assert len(widgets) == 2

        assert widgets[0].name == "widget_1"
        assert type(widgets[0]) is ComponentModel
        assert widgets[0].metadata == {"foo": 42.0, "bar": "custom"}

        assert widgets[1].name == "widget_2"
        assert type(widgets[1]) is ComponentModel
        assert widgets[1].metadata == {}


class TestImportPypsaNetworkRejectsNonPypsaObjects:
    """import_pypsa_network duck-types its input; feeding it objects that don't
    structurally look like a PyPSA Network should fail with a clear TypeError
    rather than an obscure AttributeError."""

    @pytest.mark.parametrize(
        "candidate",
        [
            object(),
            None,
            {"name": "not-a-network"},
            SimpleNamespace(name=123),
            SimpleNamespace(name=None),
        ],
        ids=["bare-object", "none", "dict", "non-string-name", "none-name"],
    )
    def test_rejects_object_without_a_valid_name(self, candidate: Any) -> None:
        with pytest.raises(TypeError, match="must have a 'name' property"):
            Network.import_network(FRAMEWORK_NAME, candidate)

    def test_rejects_object_missing_components(self) -> None:
        network = SimpleNamespace(name="n")
        with pytest.raises(TypeError, match=r"PyPSA\.Network must have a 'components' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_empty(self) -> None:
        component = SimpleNamespace(list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_bool_empty(self) -> None:
        component = SimpleNamespace(empty=0, list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_name(self) -> None:
        component = SimpleNamespace(empty=False)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'name' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_defaults(self) -> None:
        component = SimpleNamespace(empty=False, name="Bus")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_defaults(self) -> None:
        component = SimpleNamespace(empty=False, name="Bus", defaults={"default": {}})
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(empty=False, name="Bus", defaults=defaults_df)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(
            empty=False, name="Bus", defaults=defaults_df, static={"not": "a dataframe"}
        )
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)


class TestImportPypsaNetworkOutputAttributes:
    """The components `defaults` table carries a `status` column of
    'Input (required)' / 'Input (optional)' / 'Output'. The generated models are
    projected from the Input attributes only and are `extra="forbid"`, so Output
    attributes must not be read in as metadata -- otherwise every component of a
    solved network fails validation and lands on the generic ComponentModel
    fallback intended for unmodelled component types.
    """

    def test_output_attributes_are_not_imported_as_metadata(self) -> None:
        network = Network.import_network(FRAMEWORK_NAME, _pypsa_solved_generator())

        generators = network.list_components("Generator")
        assert len(generators) == 1
        assert generators[0].metadata == {"bus": "zone_1", "p_nom": 2000, "marginal_cost": 10}

    def test_solved_network_still_yields_typed_components(self) -> None:
        network = Network.import_network(FRAMEWORK_NAME, _pypsa_solved_generator())

        generators = network.list_components("Generator")
        assert len(generators) == 1
        assert isinstance(generators[0], Generator)


class TestImportPypsaNetworkNaNValues:
    @staticmethod
    def _nan_valued_generator() -> pypsa.Network:
        n = pypsa.Network(name="PyPSA NaN")
        n.add("Bus", "zone_1")
        n.add("Generator", "gen_1", bus="zone_1", p_nom=5)
        # p_nom_max defaults to inf, so NaN here reads as "non-default".
        n.generators.loc["gen_1", "p_nom_max"] = float("nan")
        return n

    def test_a_nan_value_is_imported_as_a_float_nan(self) -> None:
        pypsa_network = self._nan_valued_generator()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_network)

        metadata = network.list_components("Generator")[0].metadata
        nan_keys = [k for k, v in metadata.items() if isinstance(v, float) and math.isnan(v)]
        assert nan_keys == ["p_nom_max"]

    def test_a_json_dump_spells_the_nan_as_a_string(self) -> None:
        """allow_nan=False because Python emits a bare `NaN` token by default,
        which is not legal JSON and is rejected by strict parsers downstream."""
        network = Network.import_network(FRAMEWORK_NAME, self._nan_valued_generator())

        dumped = network.list_components("Generator")[0].model_dump(mode="json")
        json.dumps(dumped, allow_nan=False)
        assert dumped["p_nom_max"] == "NaN"


class TestImportClassifiesLineAndTransformerTypes:
    """Real-pypsa belt-and-braces for issue #66. The pypsa-free member suite is
    the acceptance suite; these prove the same classification against a genuine
    pypsa.Network, exercising the type(n)() standard-table reconstruction."""

    def test_referenced_and_user_line_types_stored_pristine_dropped(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0")
        n.add("Bus", "b1")
        n.add("LineType", "my_hvdc_type", r_per_length=0.01)  # user-defined
        n.add("Line", "l1", bus0="b0", bus1="b1", type="my_hvdc_type")  # references user type
        n.add("Line", "l2", bus0="b0", bus1="b1", type=STD_LINE)  # references standard
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.list_components("LineType")}
        assert stored == {"my_hvdc_type", STD_LINE}  # pristine unref standards dropped

    def test_referenced_standard_line_type_carries_values(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0")
        n.add("Bus", "b1")
        n.add("Line", "l1", bus0="b0", bus1="b1", type=STD_LINE)
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name: c for c in network.list_components("LineType")}
        assert stored[STD_LINE].metadata["r_per_length"] == 0.642

    def test_edited_standard_line_type_stored_when_unreferenced(self) -> None:
        n = pypsa.Network(name="types")
        n.line_types.loc[STD_LINE, "r_per_length"] = 999.0  # in-place edit
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.list_components("LineType")}
        assert stored == {STD_LINE}

    def test_referenced_standard_transformer_type_stored(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0", v_nom=10.0)
        n.add("Bus", "b1", v_nom=0.4)
        n.add("Transformer", "t1", bus0="b0", bus1="b1", type=STD_TRAFO)
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.list_components("TransformerType")}
        assert stored == {STD_TRAFO}


def _pypsa_with_a_series() -> pypsa.Network:
    """A PyPSA network carrying a time-varying value, which the example does not."""
    n = _pypsa_example_1()
    n.set_snapshots(list(pd.date_range("2025-01-01", periods=3, freq="h")))
    n.generators_t.p_max_pu["gen_1"] = [0.9, 0.8, 0.7]
    return n


class TestPypsaIsUnaffectedByValueKinds:
    """PyPSA parameters carry no explicit value kind, so nothing the value-kind
    machinery adds may reach its behaviour or its wire format."""

    def test_a_pypsa_network_survives_a_round_trip_unchanged(self) -> None:
        from tz_ps_models.network import NetworkModel

        network = Network.import_network(FRAMEWORK_NAME, _pypsa_example_1())
        before = network.model.model_dump()

        reloaded = NetworkModel.model_validate(before)

        assert reloaded.model_dump() == before
        assert len(reloaded.components) == len(network.model.components)
        assert reloaded.timesteps == network.model.timesteps

    def test_a_pypsa_parameter_leaves_its_value_kind_at_the_default(self) -> None:
        from tz_ps_models.parameter import ValueKind

        network = Network.import_network(FRAMEWORK_NAME, _pypsa_with_a_series())
        parameters = [p for c in network.model.components for p in c.parameters]
        assert parameters, "the fixture carries at least one series"

        assert all(p.value_kind is ValueKind.SERIES for p in parameters)
        wire = network.model.model_dump()["parameters"]
        assert all("value_kind" not in entry for entry in wire)

    def test_a_pypsa_series_stays_readable_through_its_own_attribute(self) -> None:
        """The storage half of the same guarantee.

        A series is held in the component's own field, so reading the attribute
        returns it. Route it to the explicit store instead and the wire is
        unchanged - only the attribute goes quiet, which is how this would reach
        a caller.
        """
        network = Network.import_network(FRAMEWORK_NAME, _pypsa_with_a_series())

        read_back = {
            (component.component_type, component.name, parameter.attribute): getattr(
                component, parameter.attribute, None
            )
            for component in network.model.components
            for parameter in component.parameters
        }
        assert read_back, "the fixture carries at least one series"
        for (component_type, name, attribute), value in read_back.items():
            assert isinstance(value, np.ndarray), (
                f"{component_type} {name!r} holds {attribute} as a parameter but the "
                f"attribute reads {value!r}: it is no longer in the component field."
            )

        # And the values agree with what the parameter projects.
        for component in network.model.components:
            for parameter in component.parameters:
                np.testing.assert_array_equal(
                    getattr(component, parameter.attribute), parameter.values
                )


def _list_file_warnings(caplog: pytest.LogCaptureFixture) -> list[NetworkFileWarning]:
    found = (NetworkFileWarning.find_in_log_record(record) for record in caplog.records)
    return [warning for warning in found if warning is not None]


def test_a_derived_value_the_pypsa_network_refuses_is_reported_and_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    network = pypsa.Network()
    network.add("Bus", "zone")
    network.add("Generator", "gas", bus="zone", p_nom=100.0)
    network.meta = {
        "conductor": {
            "derived_values": [
                {"name": "capacity", "expression": "sum(Generator.p_nom)"},
                {"name": "broken", "expression": "Nope.p_nom"},
            ]
        }
    }

    # Act
    with caplog.at_level(logging.WARNING):
        imported = Network.import_network(FRAMEWORK_NAME, network)

    # Assert
    [warning] = _list_file_warnings(caplog)
    assert warning.location == "derived_values.broken.expression"
    assert [value.name for value in imported.derived_values] == ["capacity"]
