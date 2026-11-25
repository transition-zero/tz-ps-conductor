"""Tests for the hand-written Network container model (#27)."""

from __future__ import annotations

import copy
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
from pydantic import ValidationError
from tz_ps_datawarehouse import ProjectNotFoundError
from tz_ps_models import (
    AttachedComponentRenameError,
    ComponentModel,
    ComponentType,
    FieldReference,
    Framework,
    InvalidNetworkValuesError,
    NetworkModel,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesIdentity,
    UnknownComponentTypeError,
    UnknownFrameworkError,
    ValueType,
)
from tz_ps_models.component import NOT_ATTRIBUTES
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import Parameter, ValueKind
from tz_ps_models.references import UnresolvedReference
from tz_ps_models.types import NetworkStatus
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_pypsa.models import Bus, Generator, Line, Link, Load

from tests.conftest import StubFramework
from tz_ps_conductor.errors import (
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


def _example_1() -> Network:
    """PyPSA's example-1 (two-zone market): seven components."""
    n = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    n.add_component("Bus", "zone_1")
    n.add_component("Bus", "zone_2")
    n.add_component("Load", "load_1", bus="zone_1", p_set=500)
    n.add_component("Load", "load_2", bus="zone_2", p_set=1500)
    n.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.add_component("Generator", "gen_2", bus="zone_2", p_nom=2000, marginal_cost=13)
    n.add_component("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


class TestAdd:
    def test_add_rejects_invalid_name(self) -> None:
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add_component("Bus", "")
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add_component("Bus", " ")
        with pytest.raises(ValueError, match="leading/trailing whitespace"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add_component("Bus", " zone_1 ")

    def test_unknown_type_rejected(self) -> None:
        with pytest.raises(UnknownComponentTypeError, match="Widget"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add_component("Widget", "w1")

    def test_typo_attribute_rejected_before_attaching(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(InvalidComponentAttributesError):
            n.add_component("Generator", "gen_1", bus="zone_1", p_nomm=2000)
        assert n.components == ()

    def test_duplicate_type_and_name_rejected(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add_component("Bus", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'Bus'"):
            n.add_component("Bus", "zone_1")

    def test_add_component_attaches_a_constructed_instance(self) -> None:
        """The typed route: construct the concrete class, then attach."""
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        generator = Generator(name="gen_1", bus="zone_1", p_nom=2000)
        assert n.add_component(generator) is n
        assert n.find_component("Generator", "gen_1") is generator

    def test_add_component_rejects_duplicates(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add_component("Bus", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'Bus'"):
            n.add_component(Bus(name="zone_1"))

    def test_add_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.add_component(widget)


class TestRemove:
    def test_remove_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.remove_component(widget)


def _build_reference_field(name: str, target: str, strength: ReferenceStrength) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="chain_fw",
        value_type=ValueType.STRING,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
        references=FieldReference(
            kind=ReferenceKind.COMPONENT, component_types=(target,), strength=strength
        ),
    )


class _ChainFramework(Framework):
    """A Meter requires a Generator, which requires a Bus; a Tag only advises one."""

    @property
    def name(self) -> str:
        return "chain_fw"

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        required = ReferenceStrength.REQUIRED
        return (
            ComponentType(name="Bus", framework_name=self.name, url_token="buses"),
            ComponentType(
                name="Generator",
                framework_name=self.name,
                url_token="generators",
                parameter_types=(_build_reference_field("bus", "Bus", required),),
            ),
            ComponentType(
                name="Meter",
                framework_name=self.name,
                url_token="meters",
                parameter_types=(_build_reference_field("generator", "Generator", required),),
            ),
            ComponentType(
                name="Tag",
                framework_name=self.name,
                url_token="tags",
                parameter_types=(
                    _build_reference_field("generator", "Generator", ReferenceStrength.ADVISORY),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


class TestRemoveWithDependents:
    def test_an_absent_component_raises_and_removes_nothing(self) -> None:
        # Arrange
        network = _example_1()

        # Act
        with pytest.raises(ComponentNotFoundError, match=r"no component 'ghost'"):
            network.remove_component_and_dependents("Bus", "ghost")

        # Assert
        assert len(network.components) == 7

    def test_on_an_unregistered_framework_only_the_named_component_is_removed(self) -> None:
        # Arrange
        network = _load_on_unregistered_framework()
        network.add_component(ComponentModel(component_type="Bus", name="b"))
        network.add_component(
            ComponentModel.model_validate({"component_type": "Generator", "name": "g", "bus": "b"})
        )

        # Act
        removed = network.remove_component_and_dependents("Bus", "b")

        # Assert
        assert [component.name for component in removed] == ["b"]
        assert [component.name for component in network.components] == ["g"]

    def test_a_component_that_requires_a_removed_dependent_is_removed_with_it(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        chain = _ChainFramework()
        monkeypatch.setitem(framework_registry._frameworks, chain.normalised_name, chain)
        network = Network.parse_model(NetworkModel(name="n", framework_name=chain.name))
        for data in (
            {"component_type": "Bus", "name": "b"},
            {"component_type": "Generator", "name": "g", "bus": "b"},
            {"component_type": "Meter", "name": "m", "generator": "g"},
        ):
            network.add_component(ComponentModel.model_validate(data))

        # Act
        removed = network.remove_component_and_dependents("Bus", "b")

        # Assert
        assert [(component.component_type, component.name) for component in removed] == [
            ("Bus", "b"),
            ("Generator", "g"),
            ("Meter", "m"),
        ]
        assert network.components == ()

    def test_the_dependents_follow_a_chain_of_required_references(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        chain = _ChainFramework()
        monkeypatch.setitem(framework_registry._frameworks, chain.normalised_name, chain)
        network = Network.parse_model(NetworkModel(name="n", framework_name=chain.name))
        for data in (
            {"component_type": "Bus", "name": "b"},
            {"component_type": "Generator", "name": "g", "bus": "b"},
            {"component_type": "Meter", "name": "m", "generator": "g"},
        ):
            network.add_component(ComponentModel.model_validate(data))

        # Act
        referrers = network.list_referrers("Bus", "b")
        dependents = network.list_dependents("Bus", "b")

        # Assert
        assert [(referrer.component_type, referrer.name) for referrer in referrers] == [
            ("Generator", "g")
        ]
        assert [(component.component_type, component.name) for component in dependents] == [
            ("Generator", "g"),
            ("Meter", "m"),
        ]


class TestLookup:
    def test_list_components_accepts_component_type(self) -> None:
        n = _example_1()
        load_type = next(
            ct
            for ct in Framework.get(tz_ps_pypsa.FRAMEWORK_NAME).component_types
            if ct.name == "Load"
        )
        assert n.list_components(load_type) == n.list_components("Load")

    def test_empty_name_rejected(self) -> None:
        with pytest.raises(ValidationError):
            Network(name="", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    def test_assignment_is_validated(self) -> None:
        """validate_assignment: rebinding fields re-runs the validators."""
        n = _example_1()
        with pytest.raises(ValidationError):
            n.name = ""
        with pytest.raises(ValueError, match="duplicate component"):
            n.components = [Bus(name="b"), Bus(name="b")]
        with pytest.raises(ValueError, match="duplicate components"):
            n.components = [
                Bus(name="b"),
                Bus(name="b"),
                Line(name="l", bus0="a", bus1="b"),
                Line(name="l", bus0="a", bus1="b"),
            ]
        with pytest.raises(ValueError, match="duplicate component"):
            n.components = [Bus(name="b"), Bus(name="b"), Bus(name="b")]

    def test_duplicates_rejected_on_load_not_just_via_add(self) -> None:
        payload = {
            "framework_name": tz_ps_pypsa.FRAMEWORK_NAME,
            "name": "n",
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Bus", "name": "zone_1"},
            ],
        }
        with pytest.raises(ValidationError, match="duplicate component"):
            Network.parse_model(payload)


def _with_a_plain_bus(*parsed: Bus) -> Network:
    # The PyPSA importer leaves a plain ComponentModel under a typed key when it cannot
    # build a row, and the components setter is the one way to place one without it.
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.components = [*parsed, ComponentModel(name="zone_1", component_type="Bus")]
    return network


class TestPlainComponentModel:
    def test_a_lookup_by_class_does_not_find_it(self) -> None:
        assert _with_a_plain_bus().find_component(Bus, "zone_1") is None

    def test_a_lookup_by_type_name_finds_it(self) -> None:
        found = _with_a_plain_bus().find_component("Bus", "zone_1")
        assert found is not None and not isinstance(found, Bus)

    def test_a_listing_by_class_holds_only_the_parsed_components(self) -> None:
        network = _with_a_plain_bus(Bus(name="zone_2"))

        assert [bus.name for bus in network.list_components(Bus)] == ["zone_2"]
        assert {bus.name for bus in network.list_components("Bus")} == {"zone_1", "zone_2"}

    def test_a_removal_by_class_is_refused_and_keeps_it(self) -> None:
        network = _with_a_plain_bus()

        with pytest.raises(ComponentNotFoundError, match="no component 'zone_1' of type 'Bus'"):
            network.remove_component(Bus(name="zone_1"))

        assert network.find_component("Bus", "zone_1") is not None

    def test_a_removal_by_class_if_present_answers_nothing(self) -> None:
        network = _with_a_plain_bus()

        assert network.remove_component_if_present(Bus(name="zone_1")) is None
        assert network.find_component("Bus", "zone_1") is not None

    def test_a_replacement_by_class_takes_its_place(self) -> None:
        network = _with_a_plain_bus()
        plain = network.find_component("Bus", "zone_1")

        network.add_or_replace_component(Bus(name="zone_1", v_nom=400))

        assert plain is not None and not isinstance(plain, Bus)
        found = network.find_component(Bus, "zone_1")
        assert found is not None and found.v_nom == 400


class TestEquality:
    def test_not_equal_to_non_network(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n != "not a network"
        assert n != 42


class _ForeignComponent(ComponentModel):
    component_type: str = "Technology"


def _load_on_unregistered_framework() -> Network:
    return Network.parse_model(NetworkModel(name="n", framework_name="unknown"))


class TestFramework:
    def test_get_framework_raises_for_unregistered(self) -> None:
        n = _load_on_unregistered_framework()
        with pytest.raises(UnknownFrameworkError, match="not registered"):
            _ = n.framework

    def test_framework_name_setter(self, acme_framework: Framework) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.framework_name = "acme-fw"
        assert n.framework_name == "acme-fw"
        assert n.has_registered_framework is True

    def test_load_network_file_refuses_an_unregistered_name(self, tmp_path: Path) -> None:
        with pytest.raises(UnknownFrameworkError, match="'pypssa'"):
            Network.load_network_file("pypssa", tmp_path / "x.nc")

    def test_load_network_file_reports_a_directory_as_not_a_file(self, tmp_path: Path) -> None:
        # The path has no file extension, so the reader search would refuse it for that.
        directory = tmp_path / "network"
        directory.mkdir()

        with pytest.raises(NetworkLoadError) as refused:
            Network.load_network_file("pypsa", directory)

        assert refused.value.reason is LoadFailureReason.NOT_A_FILE

    def test_load_network_file_reports_a_missing_path_as_not_found(self, tmp_path: Path) -> None:
        with pytest.raises(NetworkLoadError) as refused:
            Network.load_network_file("pypsa", tmp_path / "network")

        assert refused.value.reason is LoadFailureReason.FILE_NOT_FOUND

    @pytest.mark.parametrize("value", [None, 5])
    def test_framework_name_setter_refuses_a_non_string(self, value: object) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(TypeError, match="framework_name"):
            n.framework_name = value  # type: ignore[assignment]
        assert n.framework_name == "pypsa"

    def test_an_instance_other_than_the_registered_one_is_refused(self) -> None:
        impostor = StubFramework("PyPSA")
        with pytest.raises(UnknownFrameworkError, match="'PyPSA'"):
            Network(name="n", framework=impostor)
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(UnknownFrameworkError, match="'PyPSA'"):
            n.framework = impostor
        assert n.framework is Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)

    def test_framework_setter_refuses_an_unregistered_instance(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(UnknownFrameworkError, match="'stub-fw'"):
            n.framework = StubFramework("stub-fw")
        assert n.framework_name == "pypsa"

    def test_framework_getter_returns_registered_framework(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.framework is Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)

    def test_framework_setter_updates_framework_name(self, acme_framework: Framework) -> None:
        n = Network(name="n", framework="acme-fw")
        fw = Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)
        n.framework = fw
        assert n.framework_name == fw.name.lower()
        assert n.framework is fw

    def test_framework_setter_rejects_non_framework(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(TypeError, match="must be Framework"):
            n.framework = "not-a-framework"  # type: ignore[assignment]


class TestUnregisteredFramework:
    def test_add_with_valid_metadata_attributes(self) -> None:
        n = _load_on_unregistered_framework()
        c = n.add_component("Bus", "zone_1", v_nom=110.0).find_component("Bus", "zone_1")
        assert c is not None
        assert c.metadata["v_nom"] == 110.0

    def test_add_rejects_invalid_attribute_type(self) -> None:
        n = _load_on_unregistered_framework()
        with pytest.raises(ValueError, match="Invalid component attributes"):
            n.add_component("Bus", "zone_1", tags=["a", "b"])

    def test_add_names_each_refused_attribute(self) -> None:
        n = _load_on_unregistered_framework()
        with pytest.raises(InvalidComponentAttributesError) as refused:
            n.add_component("Bus", "zone_1", v_nom=110.0, tags=["a"], owner=object())
        assert [failure.attribute for failure in refused.value.failures] == ["tags", "owner"]

    @pytest.mark.parametrize("values", [[0.1, 0.2, 0.3], [0.1, 0.2]])
    def test_add_refuses_a_series_for_holding_none_not_for_its_length(
        self, values: list[float]
    ) -> None:
        # A generic component takes no series, so a list is refused for that whatever its
        # length, as on a registered framework's attribute that takes no series.
        n = _load_on_unregistered_framework().set_timesteps(["t0", "t1", "t2"])
        with pytest.raises(InvalidComponentAttributesError) as refused:
            n.add_component("Generator", "g", p_max_pu=values)
        assert [failure.attribute for failure in refused.value.failures] == ["p_max_pu"]

    def test_a_lookup_by_another_framework_class_answers_empty(self) -> None:
        network = _load_on_unregistered_framework()

        assert network.find_component(_ForeignComponent, "t1") is None
        assert network.list_components(_ForeignComponent) == []

    def test_component_methods_permissive_for_unregistered_framework(self) -> None:
        n = _load_on_unregistered_framework()
        widget = ComponentModel(component_type="Widget", name="w1")
        assert n.add_component(widget) is n
        assert n.remove_component_if_present(widget) is widget


class TestAddOrReplace:
    def test_add_or_replace_component_new_returns_the_network(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        bus = Bus(name="zone_1")
        assert n.add_or_replace_component(bus) is n
        assert n.find_component("Bus", "zone_1") is bus

    def test_add_or_replace_component_existing_returns_old(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        first = n.add_component("Bus", "zone_1").find_component("Bus", "zone_1")
        replacement = Bus(name="zone_1")
        assert n.add_or_replace_component(replacement) is n
        assert n.find_component("Bus", "zone_1") is replacement
        assert replacement is not first

    def test_add_or_replace_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.add_or_replace_component(widget)


class TestRemoveIfPresent:
    def test_remove_component_if_present_detaches_and_returns(self) -> None:
        n = _example_1()
        bus = n.find_component("Bus", "zone_1")
        assert bus is not None
        assert n.remove_component_if_present(bus) is bus
        assert n.find_component("Bus", "zone_1") is None

    def test_remove_component_if_present_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.remove_component_if_present(widget)

    def test_component_attached_via_setter_is_removable_by_type_and_name(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        n.components = [*n.components, widget]  # setter bypasses type validation
        assert n.remove_component("Widget", "w1") is widget
        assert n.find_component("Widget", "w1") is None

    def test_component_attached_via_setter_is_still_removable(self) -> None:
        """
        Should widget never be added in the first place if removing it causes
        "ValueError: Invalid component type Widget for PyPSA framework"?
        """
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        n.components = [*n.components, widget]  # setter bypasses type validation
        assert n.find_component("Widget", "w1") is widget
        assert n.remove_component_if_present(widget) is widget


class TestTimesteps:
    def test_set_timesteps_canonicalises(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.timesteps = [1, 2, 3]
        assert n.timesteps == ("1", "2", "3")

    @pytest.mark.parametrize("label", ["2031", b"2031"])
    def test_set_timesteps_refuses_a_string_as_the_setter_does(self, label: object) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(ValueError, match="not a string"):
            n.set_timesteps(label)  # type: ignore[arg-type]
        assert n.timesteps == ()


def _dispatch_over(timesteps: tuple[str, ...]) -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = timesteps
    network.add_component("Bus", "zone_1")
    network.add_component("Generator", "gas", bus="zone_1", p_nom=100.0)
    network.add_component("Load", "demand", bus="zone_1", p_set=30.0)
    return network


class TestTimestepsWhileSeriesAreHeld:
    @pytest.mark.parametrize(
        "axis",
        [("t0", "t1", "t2"), ("t1", "t0"), ("a", "b"), ("t0",), ()],
        ids=["extending", "reordering", "relabelling", "cutting", "emptying"],
    )
    def test_any_change_while_an_input_series_is_held_is_refused(
        self, axis: tuple[str, ...]
    ) -> None:
        # Arrange
        network = _dispatch_over(("t0", "t1"))
        load = network.find_component(Load, "demand")
        assert load is not None
        load.p_set = np.array([30.0, 20.0])
        before = network.model.model_dump()

        # Act
        with pytest.raises(TimestepsHaveSeriesError, match="slice") as refused:
            network.timesteps = axis

        # Assert
        assert refused.value.series == (SeriesIdentity("Load", "demand", "p_set"),)
        assert network.model.model_dump() == before

    def test_the_axis_already_held_is_kept_while_an_input_series_is_held(self) -> None:
        # Arrange
        network = _dispatch_over(("1", "2"))
        load = network.find_component(Load, "demand")
        assert load is not None
        load.p_set = np.array([30.0, 20.0])

        # Act
        network.timesteps = [1, 2]

        # Assert
        assert network.timesteps == ("1", "2")

    def test_an_output_series_does_not_hold_the_axis_and_a_replace_drops_it(self) -> None:
        # Arrange
        document = _dispatch_over(("now",)).model.model_dump()
        document["status"] = NetworkStatus.SUCCEEDED.value
        document["metadata"] = {"objective": 1500.0}
        document["parameters"] = [
            *document.get("parameters", []),
            {
                "component_type": "Generator",
                "component_name": "gas",
                "attribute": "p",
                "value_kind": "series",
                "values": [30.0],
            },
        ]
        solved = Network.parse_model(document)

        # Act
        solved.timesteps = ("t0", "t1")

        # Assert
        assert solved.timesteps == ("t0", "t1")
        assert solved.model.status is NetworkStatus.NOT_RUN
        assert solved.model.metadata == {}
        assert "p" not in {parameter.attribute for parameter in solved.model.parameters}


class TestSlicingTheTimesteps:
    @staticmethod
    def _with_series() -> Network:
        network = _dispatch_over(("t0", "t1", "t2"))
        load = network.find_component(Load, "demand")
        assert load is not None
        load.p_set = np.array([30.0, 20.0, 10.0])
        return network

    def test_every_series_keeps_the_values_at_the_kept_labels(self) -> None:
        # Arrange
        network = self._with_series()

        # Act
        network.slice_timesteps(["t0", "t2"])

        # Assert
        load = network.find_component(Load, "demand")
        assert load is not None
        assert network.timesteps == ("t0", "t2")
        np.testing.assert_array_equal(load.p_set, [30.0, 10.0])
        network.model.validate_values()

    def test_each_snapshot_weighting_keeps_the_values_at_the_kept_labels(self) -> None:
        # Arrange
        network = self._with_series()
        network.snapshot_weightings = {"objective": [1.0, 2.0, 3.0]}

        # Act
        network.slice_timesteps(["t0", "t2"])

        # Assert
        assert network.snapshot_weightings["objective"] == (1.0, 3.0)
        network.validate()

    def test_a_slice_drops_the_results(self) -> None:
        # Arrange
        document = self._with_series().model.model_dump()
        document["status"] = NetworkStatus.SUCCEEDED.value
        document["metadata"] = {"objective": 1500.0}
        solved = Network.parse_model(document)

        # Act
        solved.slice_timesteps(["t1"])

        # Assert
        assert solved.model.status is NetworkStatus.NOT_RUN
        assert solved.model.metadata == {}

    @pytest.mark.parametrize(
        ("keep", "position"),
        [(["t0", "t9"], 1), (["t2", "t0"], 1), (["t0", "t0"], 1), ([], None)],
        ids=["unknown", "out-of-order", "repeated", "empty"],
    )
    def test_labels_the_axis_cannot_keep_are_refused_and_change_nothing(
        self, keep: list[str], position: int | None
    ) -> None:
        # Arrange
        network = self._with_series()

        # Act
        with pytest.raises(TimestepsSliceRefusedError) as refused:
            network.slice_timesteps(keep)

        # Assert
        assert [label.position for label in refused.value.refused] == [position]
        assert network.timesteps == ("t0", "t1", "t2")


class TestSeries:
    """Per-timestep series are set on the component, not through the network.

    The network owns only the shared ``timesteps`` axis; a component obtained from
    it (or built before ``add``) carries and reports its own series.
    """

    @staticmethod
    def _with_timesteps() -> Network:
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ["s0", "s1", "s2"]
        network.add_component("Bus", "zone_1")
        network.add_component("Generator", "solar", bus="zone_1")
        return network

    @staticmethod
    def _solar(network: Network) -> Generator:
        solar = network.find_component("Generator", "solar")
        assert isinstance(solar, Generator)
        return solar

    def test_series_assigned_on_the_component_is_visible_through_the_network(self) -> None:
        network = self._with_timesteps()
        self._solar(network).p_max_pu = np.array([0.1, 0.5, 0.9])
        np.testing.assert_array_equal(self._solar(network).p_max_pu, [0.1, 0.5, 0.9])

    def test_a_series_set_before_add_survives_add(self) -> None:
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ["s0", "s1", "s2"]
        network.add_component("Bus", "zone_1")
        solar = Generator(name="solar", bus="zone_1")
        solar.p_max_pu = np.array([0.1, 0.5, 0.9])
        network.add_component(solar)
        np.testing.assert_array_equal(self._solar(network).p_max_pu, [0.1, 0.5, 0.9])

    def test_series_bearing_attributes_are_reported_by_the_component(self) -> None:
        solar = self._solar(self._with_timesteps())
        solar.p_max_pu = np.array([0.1, 0.5, 0.9])
        assert [p.attribute for p in solar.parameters] == ["p_max_pu"]

    def test_assigning_a_series_keeps_non_finite_numbers_as_floats(self) -> None:
        network = self._with_timesteps()
        self._solar(network).p_max_pu = [float("nan"), 0.5, "Infinity"]  # type: ignore[assignment]
        np.testing.assert_array_equal(self._solar(network).p_max_pu, [math.nan, 0.5, math.inf])

    def test_assigning_a_series_to_a_non_capable_attribute_is_rejected(self) -> None:
        network = self._with_timesteps()
        bus = network.find_component("Bus", "zone_1")
        assert isinstance(bus, Bus)
        with pytest.raises(ValueError, match="series-capable"):
            bus.v_nom = [1.0, 1.0, 1.0]  # type: ignore[assignment]

    def test_series_survive_a_dump_and_reload(self) -> None:
        # The end-to-end public path: build with a series, dump, reload.
        network = self._with_timesteps()
        self._solar(network).p_max_pu = np.array([0.1, 0.5, 0.9])
        reloaded = Network.parse_model(network.model_dump())
        np.testing.assert_array_equal(self._solar(reloaded).p_max_pu, [0.1, 0.5, 0.9])
        assert reloaded == network

    def test_removing_a_series_leaves_the_attribute_unset(self) -> None:
        # The scalar is replaced by the series, not hidden behind it, so a removal
        # has one answer whether or not a scalar was there first.
        network = self._with_timesteps()
        self._solar(network).p_max_pu = 0.4
        self._solar(network).p_max_pu = np.array([0.1, 0.5, 0.9])
        self._solar(network).remove_parameter("p_max_pu")
        assert self._solar(network).p_max_pu is None

    def test_assigning_an_empty_list_clears_the_series(self) -> None:
        network = self._with_timesteps()
        self._solar(network).p_max_pu = np.array([0.1, 0.5, 0.9])
        self._solar(network).p_max_pu = []  # type: ignore[assignment]
        assert self._solar(network).p_max_pu is None

    def test_replacing_a_component_replaces_its_series(self) -> None:
        # A series rides on its component: the replacement's series wins.
        network = self._with_timesteps()
        self._solar(network).p_max_pu = np.array([0.1, 0.5, 0.9])
        replacement = Generator(name="solar", bus="zone_1")
        replacement.p_max_pu = np.array([0.2, 0.6, 1.0])
        network.add_or_replace_component(replacement)
        np.testing.assert_array_equal(self._solar(network).p_max_pu, [0.2, 0.6, 1.0])


@pytest.mark.usefixtures("acme_framework")
class TestSave:
    def test_raises_when_project_does_not_exist(
        self,
    ) -> None:
        n = Network(name="n", framework="acme-fw")
        n.project_name = "ghost"
        with pytest.raises(ProjectNotFoundError):
            n.save(title="v1")

    def test_saves_by_default_with_no_project_assigned(
        self,
    ) -> None:
        # project_name defaults to "" - the reserved, always-existing
        # "unassigned" project - so a brand-new Network needs no project
        # setup at all before its first save().
        n = Network(name="baseline", framework="acme-fw")
        assert n.project_name == ""
        info = n.save(title="Initial version")
        assert info.version_number == 1
        assert n.version == info.version_id

    def test_second_save_with_no_project_assigned_updates(
        self,
    ) -> None:
        n = Network(name="baseline", framework="acme-fw")
        n.save(title="v1")
        info = n.save(title="v2")
        assert info.version_number == 2

    def test_first_save_creates_the_network(
        self,
    ) -> None:
        Project.create("acme")
        n = Network(name="baseline", framework="acme-fw")
        n.project_name = "acme"
        info = n.save(title="Initial version")
        assert info.version_number == 1
        assert n.version == info.version_id

    def test_second_save_updates_the_existing_network(
        self,
    ) -> None:
        Project.create("acme")
        n = Network(name="baseline", framework="acme-fw")
        n.project_name = "acme"
        n.save(title="v1")
        info = n.save(title="v2")
        assert info.version_number == 2


@pytest.mark.usefixtures("acme_framework")
class TestUnsavedChanges:
    def test_a_network_never_saved_has_unsaved_changes(self) -> None:
        assert Network(name="n", framework="acme-fw").has_unsaved_changes is True

    def test_a_network_just_saved_has_none(self) -> None:
        network = Network(name="n", framework="acme-fw")

        network.save(title="v1")

        assert network.has_unsaved_changes is False

    def test_a_network_just_loaded_has_none(self) -> None:
        Network(name="n", framework="acme-fw").save(title="v1")

        assert Project.get("").get_network("n").has_unsaved_changes is False

    def test_an_edit_after_a_save_is_an_unsaved_change(self) -> None:
        network = Network(name="n", framework="acme-fw")
        network.save(title="v1")

        network.description = "2030 pathways"

        assert network.has_unsaved_changes is True


@pytest.mark.usefixtures("acme_framework")
class TestDescription:
    def test_defaults_to_empty(self) -> None:
        assert Network(name="n", framework="acme-fw").description == ""

    def test_describing_a_solved_network_drops_what_the_solve_said(self) -> None:
        # Arrange
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.model.status = NetworkStatus.SUCCEEDED
        network.model.metadata = {"objective": 1234.5}

        # Act
        network.description = "2030 pathways"

        # Assert
        assert network.model.status is NetworkStatus.NOT_RUN
        assert network.model.metadata == {}

    def test_the_description_it_already_holds_keeps_what_the_solve_said(self) -> None:
        # Arrange
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.description = "2030 pathways"
        network.model.status = NetworkStatus.SUCCEEDED

        # Act
        network.description = "2030 pathways"

        # Assert
        assert network.model.status is NetworkStatus.SUCCEEDED


@pytest.mark.usefixtures("acme_framework")
class TestValidationOnSaveAndSolve:
    """A network with a series of the wrong length must not reach storage or a
    solver: both entry points validate first."""

    def _misaligned(self) -> Network:
        network = Network(name="misaligned", framework="acme-fw")
        network.model.timesteps = ("2025", "2030", "2035")
        bus = ComponentModel(name="b1", component_type="bus")
        network.model.add_or_replace(bus)
        generator = _SeriesBus(name="g1", component_type="bus")
        generator.p_max_pu = (0.5, 0.5)
        network.model.add_or_replace(generator)
        return network

    def test_saving_validates_first(self) -> None:
        from tz_ps_models.errors import InvalidNetworkValuesError

        with pytest.raises(InvalidNetworkValuesError, match="2 values.*3 timesteps"):
            self._misaligned().save(title="should not persist")

    def test_solving_validates_first(self) -> None:
        from tz_ps_models.errors import InvalidNetworkValuesError

        with pytest.raises(InvalidNetworkValuesError, match="2 values.*3 timesteps"):
            self._misaligned().solve()


class TestReferencesOnSave:
    def test_each_problem_of_an_invalid_network_gives_a_location_and_a_message(self) -> None:
        # Arrange
        # A wrong count reaches validate() only through a loaded network: the add refuses
        # one, and the timesteps cannot change while a series is held.
        builder = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        builder.set_timesteps(["t0", "t1", "t2"])
        builder.add_component("Bus", "a")
        builder.add_component("Generator", "wind", bus="ghost")
        builder.add_component("Generator", "solar", bus="a")
        solar = builder.model.find_component_of_class(Generator, "solar")
        assert solar is not None
        solar.set_parameter(
            Parameter(attribute="p_max_pu", values=(0.1, 0.4)), check_capability=False
        )
        network = Network.parse_model(builder.model_dump())

        # Act
        with pytest.raises(InvalidNetworkValuesError) as refused:
            network.validate()

        # Assert
        problems = {problem.location: problem for problem in refused.value.problems}
        assert all(problem.message for problem in problems.values())
        assert [(p.component_type, p.name, p.attribute) for p in refused.value.problems] == [
            ("Generator", "solar", "p_max_pu"),
            ("Generator", "wind", "bus"),
        ]
        wind = problems["Generator.wind.bus"]
        assert isinstance(wind, UnresolvedReference)
        assert wind.strength is ReferenceStrength.REQUIRED
        assert "ghost" in wind.message
        assert "2 values" in problems["Generator.solar.p_max_pu"].message
        assert "3 timesteps" in problems["Generator.solar.p_max_pu"].message

    def test_a_line_type_matches_a_standard_type_by_case(self) -> None:
        # Arrange
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.add_component("Bus", "x")
        network.add_component("Bus", "y")
        network.add_component(
            "Line", "shipped", bus0="x", bus1="y", type="Al/St 240/40 2-bundle 220.0"
        )
        network.add_component(
            "Line", "lowered", bus0="x", bus1="y", type="al/st 240/40 2-bundle 220.0"
        )

        # Act
        with pytest.raises(InvalidNetworkValuesError) as refused:
            network.save(title="v1")

        # Assert
        assert [problem.location for problem in refused.value.problems] == ["Line.lowered.type"]


def _network_around_bus_b() -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.model.timesteps = ("t0", "t1")
    network.add_component("Bus", "b")
    network.add_component("Bus", "x")
    network.add_component("Bus", "y")
    network.add_component("Carrier", "wind")
    network.add_component("Generator", "g", bus="b", carrier="wind", p_max_pu=[0.1, 0.2])
    network.add_component("Link", "l", bus0="x", bus1="y", bus2="b")
    network.add_component("Shape", "s", component="Bus", idx="b")
    return network


def _read_metadata(network: Network, component_type: str, name: str, attribute: str) -> object:
    component = network.find_component(component_type, name)
    assert component is not None
    return component.metadata.get(attribute)


class TestRename:
    def test_every_referrer_names_the_new_name(self) -> None:
        # Arrange
        network = _network_around_bus_b()

        # Act
        network.update_component_name("Bus", "b", "c")

        # Assert
        assert network.find_component("Bus", "b") is None
        assert [bus.name for bus in network.list_components("Bus")] == ["c", "x", "y"]
        assert _read_metadata(network, "Generator", "g", "bus") == "c"
        assert _read_metadata(network, "Link", "l", "bus2") == "c"
        assert _read_metadata(network, "Shape", "s", "idx") == "c"
        assert network.list_unresolved_references() == []

    def test_the_series_follow_the_component(self) -> None:
        # Arrange
        network = _network_around_bus_b()

        # Act
        renamed = network.update_component_name("Generator", "g", "h")

        # Assert
        assert network.find_component("Generator", "h") is renamed
        series = renamed.find_parameter("p_max_pu")
        assert series is not None
        assert series.values.tolist() == [0.1, 0.2]

    def test_a_component_naming_itself_names_its_new_name(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        network.add_component("Shape", "t", component="Shape", idx="t")

        # Act
        network.update_component_name("Shape", "t", "u")

        # Assert
        assert _read_metadata(network, "Shape", "u", "idx") == "u"
        assert network.list_unresolved_references() == []

    def test_a_renamed_carrier_is_still_named(self) -> None:
        # Arrange
        network = _network_around_bus_b()

        # Act
        network.update_component_name("Carrier", "wind", "onshore")

        # Assert
        assert _read_metadata(network, "Generator", "g", "carrier") == "onshore"

    def test_a_rename_drops_the_results(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        network.model.status = NetworkStatus.SUCCEEDED
        network.model.metadata = {"objective": 1.0}

        # Act
        network.update_component_name("Generator", "g", "h")

        # Assert
        assert network.model.status is NetworkStatus.NOT_RUN

    def test_a_name_the_type_holds_is_refused_and_nothing_changes(self) -> None:
        # Arrange
        network = _network_around_bus_b()

        # Act
        with pytest.raises(DuplicateComponentError):
            network.update_component_name("Bus", "b", "x")

        # Assert
        assert network.find_component("Bus", "b") is not None
        assert _read_metadata(network, "Generator", "g", "bus") == "b"

    def test_a_component_the_network_does_not_hold_is_not_found(self) -> None:
        # Arrange
        network = _network_around_bus_b()

        # Act / Assert
        with pytest.raises(ComponentNotFoundError):
            network.update_component_name("Bus", "ghost", "c")

    def test_assigning_the_name_of_an_attached_component_raises(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        bus = network.find_component("Bus", "b")
        assert bus is not None

        # Act
        with pytest.raises(AttachedComponentRenameError):
            bus.name = "c"

        # Assert
        assert network.find_component("Bus", "b") is bus
        assert bus.name == "b"

    def test_a_removed_component_may_be_renamed_by_assignment(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        bus = network.remove_component("Bus", "x")

        # Act
        bus.name = "w"

        # Assert
        assert bus.name == "w"

    def test_a_copy_of_an_attached_component_may_be_renamed_by_assignment(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        bus = network.find_component("Bus", "x")
        assert bus is not None

        # Act
        copied = bus.model_copy(update={"name": "w"})

        # Assert
        assert copied.name == "w"
        assert bus.name == "x"

    def test_a_deep_copy_of_an_attached_component_may_be_renamed_by_assignment(self) -> None:
        # Arrange
        network = _network_around_bus_b()
        bus = network.find_component("Bus", "x")
        assert bus is not None

        # Act
        copied = copy.deepcopy(bus)
        copied.name = "w"

        # Assert
        assert copied.name == "w"
        assert bus.name == "x"

    def test_a_component_of_a_deep_copied_network_refuses_a_rename(self) -> None:
        # Arrange
        copied = _network_around_bus_b().model.model_copy(deep=True)
        bus = next(component for component in copied.components if component.name == "x")

        # Act / Assert
        with pytest.raises(AttachedComponentRenameError):
            bus.name = "w"


class TestSetParameterClearsTheResults:
    def test_editing_an_input_drops_what_the_last_solve_said(self) -> None:
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.model.timesteps = ("t0", "t1")
        network.add_component("Generator", "gas", bus="zone_1")
        generator = network.find_component("Generator", "gas")
        assert generator is not None
        network.set_parameter(generator, Parameter(attribute="p_max_pu", values=(0.1, 0.2)))
        network.model.status = NetworkStatus.SUCCEEDED
        network.model.metadata = {"objective": 1234.5}

        network.set_parameter(generator, Parameter(attribute="p_max_pu", values=(0.9, 0.9)))

        assert network.model.status is NetworkStatus.NOT_RUN
        assert network.model.metadata == {}

    def test_an_output_written_by_hand_does_not_survive_the_edit(self) -> None:
        # "p" is what a solve produces. A constant is not a series, so series
        # capability never barred this write, and the network has never solved, so
        # clear_results alone would return before it looked at the component.
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.model.timesteps = ("t0", "t1")
        network.add_component("Bus", "zone_1")
        network.add_component("Generator", "gas", bus="zone_1")
        generator = network.find_component("Generator", "gas")
        assert generator is not None

        network.set_parameter(
            generator, Parameter(attribute="p", value_kind=ValueKind.CONSTANT, values=(5.0,))
        )

        assert "p" not in {parameter.attribute for parameter in network.model.parameters}


class TestASeriesOnAnExtraPort:
    @pytest.mark.parametrize(
        ("component_type", "companion", "attribute"),
        [("Link", {"efficiency": 0.7}, "efficiency2"), ("Process", {"rate1": 0.4}, "rate2")],
    )
    def test_is_held_as_a_parameter_and_left_out_of_the_write_body(
        self, component_type: str, companion: dict[str, float], attribute: str
    ) -> None:
        # Arrange
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ("t0", "t1", "t2")
        for bus in ("elec", "h2", "heat"):
            network.add_component("Bus", bus)

        # Act
        network.add_component(
            component_type,
            "x",
            bus0="elec",
            bus1="h2",
            bus2="heat",
            **companion,
            **{attribute: [0.1, 0.2, 0.3]},
        )

        # Assert
        component = network.find_component(component_type, "x")
        assert component is not None
        parameter = component.find_parameter(attribute)
        assert parameter is not None
        assert [float(value) for value in parameter.values] == [0.1, 0.2, 0.3]
        assert attribute not in component.serialize_write_body()


class _SeriesBus(ComponentModel):
    series_fields = frozenset({"p_max_pu"})


class TestSetParameter:
    def test_a_parameter_on_a_component_this_network_does_not_hold_is_refused(self) -> None:
        # The parameter would attach to a detached object, and the caller would see
        # nothing wrong until the network came back without it.
        network = Network(name="here", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ("2025",)
        other = Network(name="elsewhere", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        other.add_component("Bus", "zone_1")
        other.add_component("Generator", "gen_1", bus="zone_1")
        stray = other.find_component("Generator", "gen_1")
        assert stray is not None

        with pytest.raises(ValueError, match="gen_1"):
            network.set_parameter(
                stray,
                Parameter(
                    attribute="marginal_cost",
                    value_kind=ValueKind.CONSTANT,
                    values=(10.0,),
                ),
            )

    @pytest.mark.parametrize(
        "parameter",
        [
            Parameter(attribute="efficiency", value_kind=ValueKind.CONSTANT, values=(0.6,)),
            Parameter(attribute="efficiency", values=(0.1, 0.2, 0.3)),
        ],
        ids=["constant", "series"],
    )
    def test_a_value_over_a_curve_is_refused_and_keeps_the_curve(
        self, parameter: Parameter
    ) -> None:
        # Arrange
        network = Network(name="here", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ("t0", "t1", "t2")
        network.add_component("Bus", "gas")
        network.add_component("Bus", "elec")
        network.add_component("Link", "ccgt", bus0="gas", bus1="elec", p_nom=100)
        network.get_component_handle("Link", "ccgt").set_curve(efficiency={0.0: 1.0, 0.5: 0.9})
        link = network.find_component("Link", "ccgt")
        assert link is not None

        # Act
        with pytest.raises(ValueError, match="already holds a curve") as refusal:
            network.set_parameter(link, parameter)

        # Assert
        assert not isinstance(refusal.value, InvalidComponentAttributesError)
        held = link.find_parameter("efficiency")
        assert held is not None
        assert held.value_kind is ValueKind.CURVE
        assert held.values.tolist() == [1.0, 0.9]

    def _with_a_generic_generator(self) -> tuple[Network, ComponentModel]:
        """A network holding a `Generator` as a plain `ComponentModel`.

        Deliberately not the generated `Generator` class, whose own
        `series_fields` already lists `p_max_pu`: on that class both tests below
        would pass with the framework capability resolution removed.
        """
        network = Network(name="here", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ("2025", "2026")
        network.add_component(ComponentModel(component_type="Generator", name="gen_1"))
        generic = network.find_component("Generator", "gen_1")
        assert generic is not None
        assert not type(generic).series_fields
        return network, generic

    def test_a_series_the_framework_declares_capable_is_attached(self) -> None:
        network, generic = self._with_a_generic_generator()

        network.set_parameter(generic, Parameter(attribute="p_max_pu", values=(0.4, 0.5)))

        held = generic.find_parameter("p_max_pu")
        assert held is not None and held.values.tolist() == [0.4, 0.5]
        network.model.validate_values()

    def test_a_series_on_an_attribute_the_framework_calls_static_is_refused(self) -> None:
        network, generic = self._with_a_generic_generator()

        with pytest.raises(ValueError, match="not series-capable"):
            network.set_parameter(generic, Parameter(attribute="p_nom", values=(1.0, 2.0)))

        # The framework's own classification is what refuses, not a resolution that
        # refuses everything: the same component takes a series on the attribute
        # PyPSA does declare as series-capable.
        network.set_parameter(generic, Parameter(attribute="p_max_pu", values=(0.4, 0.5)))
        assert generic.find_parameter("p_max_pu") is not None

    def test_a_series_on_a_name_that_is_neither_a_port_nor_declared_is_refused(self) -> None:
        # Arrange
        network = Network(name="here", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ("2025", "2026")
        for name in ("elec", "h2", "heat"):
            network.add_component(Bus(name=name))
        link = Link(name="electrolyser", bus0="elec", bus1="h2", bus2="heat")
        network.add_component(link)

        # Act
        with pytest.raises(ValueError, match="not series-capable") as refusal:
            network.set_parameter(link, Parameter(attribute="marginal_cost2x", values=(1.0, 2.0)))

        # Assert
        assert not isinstance(refusal.value, InvalidComponentAttributesError)
        network.set_parameter(link, Parameter(attribute="efficiency2", values=(0.4, 0.5)))
        assert link.find_parameter("efficiency2") is not None


def _three_bus_network() -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ("t0", "t1", "t2")
    for name in ("a", "b", "c"):
        network.add_component(Bus(name=name))
    return network


def test_the_keyword_form_builds_the_same_three_port_link() -> None:
    by_name = _three_bus_network()
    by_model = _three_bus_network()

    by_name.add_component("Link", "l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
    by_model.add_component(
        Link(name="l3", bus0="a", bus1="b", bus2="c", efficiency2=[0.9, 0.9, 0.9])
    )

    from_name = by_name.find_component(Link, "l3")
    from_model = by_model.find_component(Link, "l3")
    assert isinstance(from_name, Link)
    assert isinstance(from_model, Link)
    assert from_name == from_model


@pytest.mark.parametrize("port", ["bus2", "bus7"])
def test_a_badly_typed_port_is_named_in_the_attribute_failure(port: str) -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    with pytest.raises(InvalidComponentAttributesError) as excinfo:
        network.add_component("Link", "l3", bus0="a", bus1="b", **{port: 5})

    assert [failure.attribute for failure in excinfo.value.failures] == [port]
    assert network.find_component("Link", "l3") is None


def test_no_by_name_component_method_remains() -> None:
    assert [name for name in dir(Network) if name.endswith("_by_name") or "_by_name_" in name] == []


def test_every_member_of_not_attributes_is_a_field_of_the_component_model() -> None:
    assert set(NOT_ATTRIBUTES) <= set(ComponentModel.model_fields)


def test_a_private_looking_keyword_is_an_invalid_attribute_not_a_type_error() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    with pytest.raises(InvalidComponentAttributesError):
        network.add_component("Bus", "a", _x=1)


class TestUpdateComponent:
    @staticmethod
    def _with_a_load_series() -> Network:
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ["s0", "s1", "s2"]
        network.add_component("Bus", "zone_1")
        network.add_component("Load", "demand", bus="zone_1")
        load = network.find_component("Load", "demand")
        assert isinstance(load, Load)
        load.p_set = np.array([1.0, 2.0, 3.0])
        return network

    def test_setting_a_series_attribute_replaces_the_series_with_a_constant(self) -> None:
        # Arrange
        network = self._with_a_load_series()

        # Act
        updated = network.update_component("Load", "demand", set={"p_set": 5.0})

        # Assert
        assert isinstance(updated, Load)
        assert updated.p_set == 5.0
        assert updated.parameters == ()

    def test_clearing_a_series_attribute_deletes_the_series(self) -> None:
        # Arrange
        network = self._with_a_load_series()

        # Act
        updated = network.update_component("Load", "demand", clear=["p_set"])

        # Assert
        assert isinstance(updated, Load)
        assert updated.p_set is None
        assert updated.parameters == ()

    def test_an_update_of_the_component_type_is_refused(self) -> None:
        # Arrange
        network = self._with_a_load_series()

        # Act
        with pytest.raises(InvalidComponentAttributesError) as excinfo:
            network.update_component("Load", "demand", set={"component_type": "Generator"})

        # Assert
        assert [failure.attribute for failure in excinfo.value.failures] == ["component_type"]

    def test_an_attribute_both_set_and_cleared_is_refused(self) -> None:
        # Arrange
        network = self._with_a_load_series()

        # Act
        with pytest.raises(InvalidComponentAttributesError) as excinfo:
            network.update_component("Load", "demand", set={"p_set": 5.0}, clear=["p_set"])

        # Assert
        assert [(failure.attribute, failure.message) for failure in excinfo.value.failures] == [
            ("p_set", "both set and cleared")
        ]


def _bus_network() -> Network:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "b", v_nom=110.0)
    return network


def test_add_component_refuses_a_boolean_in_a_numeric_attribute() -> None:
    network = _bus_network()

    with pytest.raises(InvalidComponentAttributesError, match="p_nom - a boolean is not a number"):
        network.add_component("Generator", "gas", bus="b", p_nom=True)

    assert network.find_component("Generator", "gas") is None


def test_add_component_reports_a_duplicate_before_its_booleans() -> None:
    network = _bus_network()

    with pytest.raises(DuplicateComponentError):
        network.add_component("Bus", "b", v_nom=True)


def test_add_or_replace_component_refuses_a_boolean_in_a_numeric_attribute() -> None:
    network = _bus_network()

    with pytest.raises(InvalidComponentAttributesError, match="v_nom - a boolean is not a number"):
        network.add_or_replace_component("Bus", "b", v_nom=True)

    held = network.find_component("Bus", "b")
    assert held is not None and held.model_dump()["v_nom"] == 110.0


def test_update_component_refuses_a_boolean_and_keeps_the_held_value() -> None:
    network = _bus_network()
    network.add_component("Generator", "gas", bus="b", p_nom=50.0)

    with pytest.raises(InvalidComponentAttributesError, match="p_nom - a boolean is not a number"):
        network.update_component("Generator", "gas", set={"p_nom": True})

    held = network.find_component("Generator", "gas")
    assert held is not None and held.model_dump()["p_nom"] == 50.0


def test_add_component_lists_a_boolean_after_the_framework_refusals() -> None:
    network = _bus_network()

    with pytest.raises(InvalidComponentAttributesError) as refused:
        network.add_component("Generator", "gas", foo=1, p_nom=True)

    assert [failure.attribute for failure in refused.value.failures] == ["bus", "foo", "p_nom"]
