"""Tests for the Framework registry."""

from __future__ import annotations

import warnings
from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_models import ComponentModel, NetworkModel, PanelQuery, RunMethod, ViewPreset
from tz_ps_models.component import (
    ComponentType,
    ComponentTypeDisplay,
    ComponentTypeSection,
    PortFamily,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
)
from tz_ps_models.errors import UnknownFrameworkError, UnsupportedFrameworkWarning
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.framework import (
    ComponentModelFramework,
    Framework,
    get_series_fields,
    is_writable_outside_a_solve,
)
from tz_ps_models.parameter import ParameterType, SeriesSupport, ValueType


class MockFramework(Framework):
    def __init__(
        self,
        name: str,
        make_component_fn: Callable[[dict[str, Any]], ComponentModel] | None = None,
        component_types: tuple[ComponentType, ...] = (),
    ) -> None:
        self._name = name
        self._make_component_fn = make_component_fn
        self._component_types = component_types

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self._component_types

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        if self._make_component_fn is not None:
            return self._make_component_fn(data)
        return ComponentModel(name=data["name"], component_type="test")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level registry state."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


# ---------------------------------------------------------------------------
# Framework.register
# ---------------------------------------------------------------------------


def test_register_returns_framework() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    assert isinstance(fw, Framework)


def test_register_sets_name() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    assert fw.name == "pypsa"


def test_register_existing_returns_same_instance() -> None:
    fw1 = Framework.register(MockFramework("pypsa"))
    fw2 = Framework.register(MockFramework("pypsa"))
    assert fw1 is fw2


def test_register_is_case_insensitive() -> None:
    fw1 = Framework.register(MockFramework("PyPSA"))
    fw2 = Framework.register(MockFramework("pypsa"))
    assert fw1 is fw2
    assert fw1.name == "PyPSA"


def test_register_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register(MockFramework(""))


def test_register_whitespace_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register(MockFramework("   "))


def test_register_distinct_names_return_different_instances() -> None:
    fw1 = Framework.register(MockFramework("pypsa"))
    fw2 = Framework.register(MockFramework("pandapower"))
    assert fw1 is not fw2


def test_register_accepts_a_framework_that_supplies_only_public_members() -> None:
    # Arrange
    public = {name: object() for name in dir(Framework) if not name.startswith("_")}
    public["name"] = "duck"
    duck = type("Duck", (), public)()

    # Act
    registered = Framework.register(duck)

    # Assert
    assert registered is duck


# ---------------------------------------------------------------------------
# Framework.register_unsupported
# ---------------------------------------------------------------------------


@pytest.mark.inspects_code
def test_registering_a_framework_as_unsupported_warns_once() -> None:
    # Act
    with pytest.warns(UnsupportedFrameworkWarning, match="my-pypsa") as first:
        registered = Framework.register_unsupported("my-pypsa")
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        again = Framework.register_unsupported("my-pypsa")

    # Assert
    unsupported = [record for record in first if record.category is UnsupportedFrameworkWarning]
    assert len(unsupported) == 1
    assert unsupported[0].filename == __file__
    assert registered.name == "my-pypsa"
    assert again is registered
    assert Framework.get("my-pypsa") is registered
    assert type(registered.build_component({"name": "g", "component_type": "Generator"})) is (
        ComponentModel
    )


def test_registering_an_installed_framework_as_unsupported_changes_nothing() -> None:
    # Arrange
    installed = Framework.register(
        MockFramework(
            "pypsa", lambda data: ComponentModel(name=data["name"], component_type="typed")
        )
    )

    # Act
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        answered = Framework.register_unsupported("pypsa")

    # Assert
    assert answered is installed
    assert Framework.get("pypsa") is installed
    assert answered.build_component({"name": "g"}).component_type == "typed"


# ---------------------------------------------------------------------------
# Framework.get
# ---------------------------------------------------------------------------


def test_get_lists_the_registered_names_for_an_unknown_name() -> None:
    Framework.register(MockFramework("pypsa"))
    Framework.register(MockFramework("osemosys"))
    with pytest.raises(
        UnknownFrameworkError, match=r"'pypssa' not registered; registered: pypsa, osemosys"
    ):
        Framework.get("pypssa")


@pytest.mark.parametrize("name", ["", "   "])
def test_get_a_blank_name_reads_as_unregistered(name: str) -> None:
    # Not a bare ValueError: a transport can map UnknownFrameworkError to a status, and
    # a blank name genuinely names no registered framework.
    with pytest.raises(UnknownFrameworkError):
        Framework.get(name)


# ---------------------------------------------------------------------------
# Framework.is_registered
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["", "   "])
def test_is_registered_is_false_for_a_blank_name(name: str) -> None:
    assert Framework.is_registered(name) is False


# ---------------------------------------------------------------------------
# Framework.build_component
# ---------------------------------------------------------------------------


def test_build_component_calls_factory() -> None:
    calls: list[dict[str, str]] = []

    def recording_factory(data: dict[str, str]) -> ComponentModel:
        calls.append(data)
        return ComponentModel(name=data["name"], component_type="test")

    fw = Framework.register(MockFramework("pypsa", make_component_fn=recording_factory))
    fw.build_component({"name": "bus_1"})

    assert calls == [{"name": "bus_1"}]


def test_build_component_returns_component_model() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    result = fw.build_component({"name": "gen_1"})
    assert isinstance(result, ComponentModel)
    assert result.name == "gen_1"


# ---------------------------------------------------------------------------
# Framework.import_network (default implementation)
# ---------------------------------------------------------------------------


def test_import_network_default_raises_when_not_overridden() -> None:
    """A Framework subclass that doesn't override import_network falls back to
    the Protocol's own default body, which must raise. Calling it via the base
    class (rather than a subclass that omits the override) sidesteps mypy's
    "trivial body" rule, which otherwise treats a non-overriding subclass as
    uninstantiable even though Python permits it at runtime."""
    fw = MockFramework("pypsa")
    with pytest.raises(NotImplementedError, match="`import_network` method is not implemented"):
        Framework.import_network(fw, object())


# ---------------------------------------------------------------------------
# ComponentModelFramework (the get_framework_or_fallback fallback)
# ---------------------------------------------------------------------------


def test_component_model_framework_name() -> None:
    assert ComponentModelFramework().name == "ComponentModelFramework"


def test_component_model_framework_import_network_raises() -> None:
    with pytest.raises(NotImplementedError, match="not implemented for ComponentModelFramework"):
        ComponentModelFramework().import_network(object())


# ---------------------------------------------------------------------------
# Framework.list_parameter_types
# ---------------------------------------------------------------------------


def _component_type(name: str, framework_name: str) -> ComponentType:
    return ComponentType(name=name, framework_name=framework_name, url_token=f"{name}s")


def test_list_parameter_types_with_matching_component_type_returns_empty_list() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    component_type = _component_type("Bus", "pypsa")
    assert fw.list_parameter_types(component_type) == []


def test_list_parameter_types_rejects_component_type_from_another_framework() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    component_type = _component_type("Bus", "pandapower")
    with pytest.raises(ValueError, match="Invalid component type for pypsa framework"):
        fw.list_parameter_types(component_type)


def test_list_parameter_types_with_matching_string_resolves_component_type() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = Framework.register(MockFramework("pypsa", component_types=(bus,)))
    assert fw.list_parameter_types("bus") == []


def test_list_parameter_types_string_lookup_is_case_insensitive() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = Framework.register(MockFramework("pypsa", component_types=(bus,)))
    assert fw.list_parameter_types("  BUS  ") == []


def test_list_parameter_types_unknown_string_raises() -> None:
    fw = Framework.register(
        MockFramework("pypsa", component_types=(_component_type("Bus", "pypsa"),))
    )
    with pytest.raises(ValueError, match="Invalid component type missing for pypsa framework"):
        fw.list_parameter_types("missing")


# ---------------------------------------------------------------------------
# Framework.get_component_type / Framework.is_owned_by_framework
# / Framework.has_component_type
# ---------------------------------------------------------------------------


def test_get_component_type_raises_for_unknown() -> None:
    fw = MockFramework("pypsa", component_types=(_component_type("Bus", "pypsa"),))
    with pytest.raises(ValueError, match="Invalid component type missing for pypsa framework"):
        fw.get_component_type("missing")


def test_get_component_type_is_case_insensitive() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = MockFramework("pypsa", component_types=(bus,))
    assert fw.get_component_type("  BUS  ") == bus


def test_component_type_matches_framework_matches() -> None:
    bus = _component_type("Bus", "pypsa")
    assert Framework.is_owned_by_framework(bus, "pypsa") is True


def test_component_type_matches_framework_mismatch() -> None:
    bus = _component_type("Bus", "pandapower")
    assert Framework.is_owned_by_framework(bus, "pypsa") is False


def test_is_owned_by_framework_name_is_normalised() -> None:
    bus = _component_type("Bus", "  PyPSA  ")
    assert Framework.is_owned_by_framework(bus, "pypsa") is True


def test_owns_component_type_instance_method_matches() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = MockFramework("pypsa")
    assert fw.has_component_type(bus) is True


def test_owns_component_type_instance_method_mismatch() -> None:
    bus = _component_type("Bus", "pandapower")
    fw = MockFramework("pypsa")
    assert fw.has_component_type(bus) is False


# ---------------------------------------------------------------------------
# Framework.version / Framework.revision
# ---------------------------------------------------------------------------


class _FrameworkWithMethods(MockFramework):
    def __init__(self, methods: tuple[RunMethod, ...]) -> None:
        super().__init__("stub")
        self._methods = methods

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return self._methods


def test_the_default_method_is_the_first_the_framework_offers() -> None:
    # Arrange
    framework = _FrameworkWithMethods(
        (
            RunMethod(name="fix", label="Fix", description="Fixes it.", is_offered=False),
            RunMethod(name="solve", label="Solve", description="Solves it."),
            RunMethod(name="flow", label="Flow", description="Flows it."),
        )
    )

    # Act
    default = framework.default_method

    # Assert
    assert default == "solve"


def test_a_framework_that_declares_no_version_reports_none() -> None:
    # Arrange
    framework = MockFramework("stub")

    # Act
    version = framework.version

    # Assert
    assert version is None


def test_the_revision_moves_with_what_the_framework_describes_and_only_with_it() -> None:
    # Arrange
    with_bus = MockFramework("stub", component_types=(_component_type("Bus", "stub"),))
    same = MockFramework("stub", component_types=(_component_type("Bus", "stub"),))
    described = _component_type("Bus", "stub").model_copy(update={"description": "a node"})
    redescribed = MockFramework("stub", component_types=(described,))

    # Act
    revisions = (with_bus.revision, same.revision, redescribed.revision)

    # Assert
    assert revisions[0] == revisions[1]
    assert revisions[0] != revisions[2]


def test_the_revision_moves_with_a_types_display() -> None:
    # Arrange
    plain = MockFramework("stub", component_types=(_component_type("Bus", "stub"),))
    drawn = _component_type("Bus", "stub").model_copy(
        update={
            "display": ComponentTypeDisplay(
                glyph=TypeGlyph.NODE,
                rank=10,
                visibility=TypeVisibility.ALWAYS,
                section=ComponentTypeSection(slug=TypeSection.NODES, rank=10),
            )
        }
    )
    redrawn = MockFramework("stub", component_types=(drawn,))

    # Act
    revisions = (plain.revision, redrawn.revision)

    # Assert
    assert revisions[0] != revisions[1]


def test_a_display_built_without_a_section_keeps_its_drawing_and_lands_in_other() -> None:
    # Act
    display = ComponentTypeDisplay(
        glyph=TypeGlyph.NODE, rank=10, visibility=TypeVisibility.WHEN_PRESENT
    )

    # Assert
    assert (display.glyph, display.rank, display.visibility, display.section, display.parent) == (
        TypeGlyph.NODE,
        10,
        TypeVisibility.WHEN_PRESENT,
        ComponentTypeSection(slug=TypeSection.OTHER, rank=0),
        None,
    )


def test_a_type_its_framework_gives_no_display_is_always_listed_at_rank_0_as_generic() -> None:
    # Act
    display = _component_type("Bus", "stub").display

    # Assert
    assert display == ComponentTypeDisplay(
        glyph=TypeGlyph.GENERIC,
        rank=0,
        visibility=TypeVisibility.ALWAYS,
        section=ComponentTypeSection(slug=TypeSection.OTHER, rank=0),
    )


# ---------------------------------------------------------------------------
# Framework build years
# ---------------------------------------------------------------------------


def test_a_framework_with_no_build_years_retires_nothing_and_carries_nothing() -> None:
    # Arrange
    framework = MockFramework("stub")
    network = NetworkModel(name="years", framework_name="stub")

    # Act
    answers = (
        framework.supports_build_years,
        framework.list_retired_assets(network, 2025),
        framework.build_carried_assets(network, 2025),
    )

    # Assert
    assert answers == (False, [], [])


# ---------------------------------------------------------------------------
# get_series_fields — capability resolution
# ---------------------------------------------------------------------------


class _FrameworkWithTypes(Framework):
    """A framework that exposes runtime component metadata (component_types)."""

    def __init__(self, name: str, component_types: tuple[ComponentType, ...]) -> None:
        self._name = name
        self._types = component_types

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self._types

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(name=data["name"], component_type=data["component_type"])

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


def _generator_type() -> ComponentType:
    return ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=(
            ParameterType(
                name="p_max_pu",
                framework_name="pypsa",
                value_type=ValueType.FLOAT,
                display_name="p_max_pu",
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
            ),
        ),
    )


def test_resolver_uses_framework_component_type_for_a_generic_fallback() -> None:
    # A bare ComponentModel of a known type carries no capability of its own, but
    # the framework's ComponentType for that type does.
    Framework.register(_FrameworkWithTypes("pypsa", (_generator_type(),)))
    bare = ComponentModel(name="solar", component_type="Generator")
    assert get_series_fields(bare, "pypsa") == frozenset({"p_max_pu"})


def test_resolver_matches_component_type_case_insensitively() -> None:
    # component_type differing only in case must still resolve to the framework's
    # ComponentType (the registry capability), not fall through to the class
    # ClassVar - consistent with list_parameter_types's case-insensitive lookup.
    Framework.register(_FrameworkWithTypes("pypsa", (_generator_type(),)))
    bare = ComponentModel(name="solar", component_type="generator")
    assert get_series_fields(bare, "pypsa") == frozenset({"p_max_pu"})


def test_list_parameter_types_returns_the_component_types_parameter_types() -> None:
    framework = _FrameworkWithTypes("pypsa", (_generator_type(),))
    parameter_types = framework.list_parameter_types("Generator")
    assert [parameter_type.name for parameter_type in parameter_types] == ["p_max_pu"]


def test_list_parameter_types_is_case_insensitive() -> None:
    framework = _FrameworkWithTypes("pypsa", (_generator_type(),))
    assert [
        parameter_type.name for parameter_type in framework.list_parameter_types("GENERATOR")
    ] == ["p_max_pu"]


def test_resolver_yields_nothing_for_an_unknown_component_type() -> None:
    # No framework declares this type and the instance is a bare model -> no
    # attribute is series-capable, so any series set is rejected downstream.
    Framework.register(_FrameworkWithTypes("pypsa", ()))
    bare = ComponentModel(name="mystery", component_type="Nonesuch")
    assert get_series_fields(bare, "pypsa") == frozenset()


def test_resolver_falls_back_to_the_instance_when_framework_lacks_metadata() -> None:
    # An unregistered framework has no component_types, but a typed instance
    # declares its own capability.
    class _TypedGenerator(ComponentModel):
        series_fields = frozenset({"p_max_pu"})

    generator = _TypedGenerator(name="solar", component_type="Generator")
    assert get_series_fields(generator, "unregistered") == frozenset({"p_max_pu"})


def _parameter_type(name: str, support: SeriesSupport, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="pypsa",
        value_type=ValueType.FLOAT,
        display_name=name,
        series_support=support,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


def _generator_with(*parameter_types: ParameterType) -> ComponentType:
    return ComponentType(
        name="Generator",
        framework_name="pypsa",
        url_token="generators",
        parameter_types=parameter_types,
    )


def _register_pypsa_generator_with(*parameter_types: ParameterType) -> None:
    Framework.register(_FrameworkWithTypes("pypsa", (_generator_with(*parameter_types),)))


def test_an_attribute_the_framework_does_not_declare_can() -> None:
    # A multi-port component grows one per network instance, so no ParameterType
    # names it and refusing it would refuse a real value.
    _register_pypsa_generator_with(
        _parameter_type("efficiency", SeriesSupport.OPTIONAL, is_output=False)
    )
    assert is_writable_outside_a_solve("Generator", "efficiency2", "pypsa")


def test_an_unregistered_framework_declares_nothing_to_refuse() -> None:
    assert is_writable_outside_a_solve("Generator", "p_max_pu", "nonesuch")


def test_an_output_family_member_is_not_writable_outside_a_solve() -> None:
    flow = _parameter_type("flow", SeriesSupport.REQUIRED, is_output=True)
    family = PortFamily(
        name="flow", base="flow", input=False, pattern=r"^flow\[carriers=[a-z]+\](?![\s\S])"
    )
    Framework.register(
        _FrameworkWithTypes(
            "pypsa", (_generator_with(flow).model_copy(update={"port_families": (family,)}),)
        )
    )

    assert not is_writable_outside_a_solve("Generator", "flow[carriers=power]", "pypsa")
    assert not is_writable_outside_a_solve("Generator", "flow", "pypsa")
    assert is_writable_outside_a_solve("Generator", "flow[carriers=Power]", "pypsa")


def test_no_map_draws_a_framework_s_networks_unless_it_declares_one() -> None:
    assert MockFramework("stub").network_map is None


def test_a_framework_offers_no_view_preset_unless_it_declares_one() -> None:
    assert MockFramework("stub").view_presets == ()


class _FrameworkWithAPreset(MockFramework):
    @property
    def view_presets(self) -> tuple[ViewPreset, ...]:
        return (ViewPreset(id="p", title="P", query=PanelQuery(expression="Generator.p_nom")),)


def test_the_revision_moves_with_the_view_presets() -> None:
    assert MockFramework("stub").revision != _FrameworkWithAPreset("stub").revision
