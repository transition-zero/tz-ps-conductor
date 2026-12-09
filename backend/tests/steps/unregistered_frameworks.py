from __future__ import annotations

import ast
import warnings
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import pypsa
import pytest
import tz_ps_models.errors as models_errors
import tz_ps_models.framework as framework_registry
import tz_ps_pypsa
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentModel, Framework
from tz_ps_models.errors import (
    UnknownFrameworkError,
    UnsupportedFrameworkWarning,
    ValueCountError,
)
from tz_ps_pypsa.models import Bus
from tz_ps_testing.stub_framework import StubFramework

from tests.support.held_values import normalise_held_value
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

RegisterStub = Callable[[str], Framework]
Unregister = Callable[[str], None]


@dataclass
class UnregisteredFrameworksContext:
    network: Network | None = None
    document: dict[str, object] | None = None
    framework: Framework | None = None
    project: Project | None = None
    returned: Network | None = None
    saved: Network | None = None
    caught: list[warnings.WarningMessage] = field(default_factory=list)
    error: Exception | None = None


@pytest.fixture
def unregistered_context() -> UnregisteredFrameworksContext:
    return UnregisteredFrameworksContext()


def _returned(context: UnregisteredFrameworksContext) -> Network:
    assert context.error is None, repr(context.error)
    assert context.returned is not None
    return context.returned


def _attempt(context: UnregisteredFrameworksContext, call: Callable[[], Network | None]) -> None:
    try:
        context.returned = call()
    except UnknownFrameworkError as error:
        context.error = error


@given(parsers.parse('no framework named "{name}" is installed or registered'))
def unregistered_given_no_framework(unregister_framework: Unregister, name: str) -> None:
    unregister_framework(name)
    assert not Framework.is_registered(name)


@given("a process in which no framework is registered")
def unregistered_given_empty_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(framework_registry, "_frameworks", {})


@given("a PyPSAFramework instance the caller built")
def unregistered_given_pypsa_instance(unregistered_context: UnregisteredFrameworksContext) -> None:
    unregistered_context.framework = tz_ps_pypsa.PyPSAFramework()


@given(
    parsers.parse(
        'a network document on framework "{framework}", holding bus "{bus}" '
        "with a v_nom of {v_nom:f}"
    )
)
def unregistered_given_document(
    unregistered_context: UnregisteredFrameworksContext,
    register_stub_framework: RegisterStub,
    unregister_framework: Unregister,
    framework: str,
    bus: str,
    v_nom: float,
) -> None:
    stub = register_stub_framework(framework)
    network = Network(name="doc", framework=stub)
    network.add_component("Bus", bus, v_nom=v_nom)
    unregistered_context.document = network.model_dump()


@given(
    parsers.parse(
        'project "{project}" holds network "{name}", saved on framework "{framework}" '
        'with generator "{generator}" holding a p_max_pu of {values}'
    )
)
def unregistered_given_saved_network(
    unregistered_context: UnregisteredFrameworksContext,
    register_stub_framework: RegisterStub,
    project: str,
    name: str,
    framework: str,
    generator: str,
    values: str,
) -> None:
    stub = register_stub_framework(framework)
    held = Project.create(project)
    network = Network(name=name, framework=stub)
    network.project_name = project
    network.set_timesteps(["t0", "t1", "t2"])
    network.add_component("Generator", generator, p_max_pu=ast.literal_eval(values))
    network.save(title="legacy")
    unregistered_context.project = held


@given(parsers.parse('framework "{name}" has since been unregistered'))
def unregistered_given_since_unregistered(unregister_framework: Unregister, name: str) -> None:
    unregister_framework(name)
    assert not Framework.is_registered(name)


@given(parsers.parse('a network built with Network(name="n", framework="{framework}")'))
def unregistered_given_network(
    unregistered_context: UnregisteredFrameworksContext, framework: str
) -> None:
    unregistered_context.network = Network(name="n", framework=framework)


@given(parsers.parse('a Framework instance named "{name}" that is not registered'))
def unregistered_given_instance(
    unregistered_context: UnregisteredFrameworksContext, unregister_framework: Unregister, name: str
) -> None:
    unregister_framework(name)
    unregistered_context.framework = StubFramework(name)


@when(parsers.parse('Network(name="n", framework="{name}") runs'))
def unregistered_when_built_by_name(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    _attempt(unregistered_context, lambda: Network(name="n", framework=name))


@when(parsers.parse('Network.import_network("{name}", a PyPSA network object) runs'))
def unregistered_when_imported_by_name(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    source = pypsa.Network()
    _attempt(unregistered_context, lambda: Network.import_network(name, source))


@when("Network.load_network_file(that instance, the two-zone NetCDF file) runs")
def unregistered_when_loaded_with_instance(
    unregistered_context: UnregisteredFrameworksContext, tmp_path: Path
) -> None:
    source = pypsa.Network()
    source.add("Bus", "zone_1", v_nom=110.0)
    source.add("Bus", "zone_2", v_nom=110.0)
    path = tmp_path / "two_zone.nc"
    source.export_to_netcdf(str(path))
    framework = unregistered_context.framework
    assert framework is not None
    _attempt(unregistered_context, lambda: Network.load_network_file(framework, path))


@when("Network.parse_model(that document) runs")
def unregistered_when_parsed(unregistered_context: UnregisteredFrameworksContext) -> None:
    document = unregistered_context.document
    _attempt(unregistered_context, lambda: Network.parse_model(document))


@when(parsers.parse('Project.get_network("{name}") runs'))
def unregistered_when_project_loads(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    project = unregistered_context.project
    assert project is not None
    _attempt(unregistered_context, lambda: project.get_network(name))


@when(parsers.parse('net.framework_name = "{name}" runs'))
def unregistered_when_name_assigned(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    network = unregistered_context.network
    assert network is not None

    def assign() -> None:
        network.framework_name = name

    _attempt(unregistered_context, assign)


@when('Network(name="n", framework=that instance) runs')
def unregistered_when_built_by_instance(
    unregistered_context: UnregisteredFrameworksContext,
) -> None:
    framework = unregistered_context.framework
    assert framework is not None
    _attempt(unregistered_context, lambda: Network(name="n", framework=framework))


@when('net.framework = that instance, on a network built on framework "pypsa" runs')
def unregistered_when_instance_assigned(
    unregistered_context: UnregisteredFrameworksContext,
) -> None:
    framework = unregistered_context.framework
    assert framework is not None
    network = Network(name="n", framework="pypsa")
    unregistered_context.network = network

    def assign() -> None:
        network.framework = framework

    _attempt(unregistered_context, assign)


@then(parsers.parse('the call raises UnknownFrameworkError naming "{name}"'))
def unregistered_then_refused(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    assert isinstance(unregistered_context.error, UnknownFrameworkError), (
        unregistered_context.error,
        unregistered_context.returned,
    )
    assert repr(name) in str(unregistered_context.error)


@then(parsers.parse('the network\'s framework_name still reads "{name}"'))
def unregistered_then_name_unchanged(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    network = unregistered_context.network
    assert network is not None
    assert network.framework_name == name


@then(parsers.parse('the call returns a network on framework "{name}"'))
def unregistered_then_returned(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    assert _returned(unregistered_context).framework_name == name.lower()


@then(parsers.parse('its bus "{bus}" is a tz_ps_pypsa Bus'))
def unregistered_then_typed_bus(
    unregistered_context: UnregisteredFrameworksContext, bus: str
) -> None:
    assert isinstance(_returned(unregistered_context).find_component("Bus", bus), Bus)


@then(parsers.parse('its bus "{bus}" is a generic ComponentModel holding a v_nom of {v_nom:f}'))
def unregistered_then_generic_bus(
    unregistered_context: UnregisteredFrameworksContext, bus: str, v_nom: float
) -> None:
    found = _returned(unregistered_context).find_component("Bus", bus)
    assert type(found) is ComponentModel
    assert found.find_value("v_nom") == v_nom


@then(
    parsers.parse(
        'generator "{generator}" is a generic ComponentModel whose p_max_pu answers {values}'
    )
)
def unregistered_then_generic_series(
    unregistered_context: UnregisteredFrameworksContext, generator: str, values: str
) -> None:
    found = _returned(unregistered_context).find_component("Generator", generator)
    assert type(found) is ComponentModel
    assert normalise_held_value(found.find_value("p_max_pu")) == ast.literal_eval(values)


@then(parsers.parse('reading its framework raises UnknownFrameworkError naming "{name}"'))
def unregistered_then_framework_unreadable(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    returned = _returned(unregistered_context)
    with pytest.raises(UnknownFrameworkError, match=repr(name)):
        _ = returned.framework


@then(parsers.parse('a bus "{bus}" added to it afterwards is a generic ComponentModel'))
def unregistered_then_later_add_generic(
    unregistered_context: UnregisteredFrameworksContext, bus: str
) -> None:
    returned = _returned(unregistered_context).add_component("Bus", bus)
    assert type(returned.find_component("Bus", bus)) is ComponentModel


@given(parsers.parse('Framework.register_unsupported("{name}") has run'))
def unregistered_given_opted_in(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    # A copy of the registry, so monkeypatch removes the opt-in when the test ends.
    monkeypatch.setattr(framework_registry, "_frameworks", dict(framework_registry._frameworks))
    with pytest.warns(UnsupportedFrameworkWarning, match=name):
        Framework.register_unsupported(name)


@when(
    parsers.parse(
        'a network "{name}" is built on framework "{framework}", given generator "{generator}" '
        "with p_nom {p_nom:f}, and saved to a project"
    )
)
def unregistered_when_built_and_saved(
    unregistered_context: UnregisteredFrameworksContext,
    name: str,
    framework: str,
    generator: str,
    p_nom: float,
) -> None:
    def build_and_save() -> Network:
        project = Project.create("p")
        network = Network(name=name, framework=framework)
        network.project_name = "p"
        network.add_component("Generator", generator, p_nom=p_nom)
        network.save(title="opted in")
        unregistered_context.saved = project.get_network(name)
        return network

    _attempt(unregistered_context, build_and_save)


@then("building and saving the network raises no error")
def unregistered_then_no_error(unregistered_context: UnregisteredFrameworksContext) -> None:
    assert unregistered_context.error is None, repr(unregistered_context.error)


@then(parsers.parse('generator "{generator}" is a generic ComponentModel holding p_nom {p_nom:f}'))
def unregistered_then_generic_generator(
    unregistered_context: UnregisteredFrameworksContext, generator: str, p_nom: float
) -> None:
    found = _returned(unregistered_context).find_component("Generator", generator)
    assert type(found) is ComponentModel
    assert found.find_value("p_nom") == p_nom


@then(parsers.parse('the saved network reads back on framework "{name}"'))
def unregistered_then_saved_reads_back(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    assert unregistered_context.saved is not None
    assert unregistered_context.saved.framework_name == name


@then(parsers.parse('its message names Framework.register_unsupported("{name}")'))
def unregistered_then_message_names_opt_in(
    unregistered_context: UnregisteredFrameworksContext, name: str
) -> None:
    assert f"Framework.register_unsupported({name!r})" in str(unregistered_context.error)


def _attempt_any(context: UnregisteredFrameworksContext, call: Callable[[], object]) -> None:
    try:
        call()
    except Exception as error:
        context.error = error


@given(
    parsers.parse(
        'a network "{name}" on framework "{framework}" with the timesteps "{t0}", "{t1}" and "{t2}"'
    )
)
def unregistered_given_timestepped_network(
    unregistered_context: UnregisteredFrameworksContext,
    name: str,
    framework: str,
    t0: str,
    t1: str,
    t2: str,
) -> None:
    network = Network(name=name, framework=framework)
    network.set_timesteps([t0, t1, t2])
    unregistered_context.network = network


@given(
    parsers.parse(
        'a document on framework "{framework}" with the timesteps "{t0}", "{t1}" and "{t2}", '
        'whose generator "{generator}" holds p_max_pu {values}'
    )
)
def unregistered_given_series_document(
    unregistered_context: UnregisteredFrameworksContext,
    unregister_framework: Unregister,
    register_stub_framework: RegisterStub,
    framework: str,
    t0: str,
    t1: str,
    t2: str,
    generator: str,
    values: str,
) -> None:
    stub = register_stub_framework(framework)
    network = Network(name="doc", framework=stub)
    network.set_timesteps([t0, t1, t2])
    network.add_component("Generator", generator, p_max_pu=ast.literal_eval(values))
    unregistered_context.document = network.model_dump()
    unregister_framework(framework)


@when(parsers.parse('generator "{generator}" is added with p_max_pu {values}'))
def unregistered_when_generator_added(
    unregistered_context: UnregisteredFrameworksContext, generator: str, values: str
) -> None:
    network = unregistered_context.network
    assert network is not None
    _attempt_any(
        unregistered_context,
        lambda: network.add_component("Generator", generator, p_max_pu=ast.literal_eval(values)),
    )


@when(parsers.parse('the handle of generator "{generator}" sets marginal_cost to {values}'))
def unregistered_when_handle_sets_series(
    unregistered_context: UnregisteredFrameworksContext, generator: str, values: str
) -> None:
    network = unregistered_context.network
    assert network is not None
    assert unregistered_context.error is None, repr(unregistered_context.error)
    handle = network.get_component_handle("Generator", generator)
    _attempt_any(unregistered_context, lambda: handle.set(marginal_cost=ast.literal_eval(values)))


@when("the document is read through parse_model")
def unregistered_when_document_parsed(unregistered_context: UnregisteredFrameworksContext) -> None:
    document = unregistered_context.document
    _attempt_any(unregistered_context, lambda: _store_parsed(unregistered_context, document))


def _store_parsed(
    context: UnregisteredFrameworksContext, document: dict[str, object] | None
) -> None:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        try:
            context.saved = Network.parse_model(document)
        finally:
            context.caught = list(caught)


@then(parsers.parse('generator "{generator}" holds both series'))
def unregistered_then_holds_both_series(
    unregistered_context: UnregisteredFrameworksContext, generator: str
) -> None:
    assert unregistered_context.error is None, repr(unregistered_context.error)
    network = unregistered_context.network
    assert network is not None
    found = network.find_component("Generator", generator)
    assert found is not None
    assert normalise_held_value(found.find_value("p_max_pu")) == (0.5, 0.6, 0.7)
    assert normalise_held_value(found.find_value("marginal_cost")) == (10.0, 20.0, 30.0)


@then("the network saves and reads back with both series")
def unregistered_then_saved_series(
    unregistered_context: UnregisteredFrameworksContext,
) -> None:
    network = unregistered_context.network
    assert network is not None
    project = Project.create("p")
    network.project_name = "p"
    network.save(title="series")
    read = project.get_network("n")
    found = read.find_component("Generator", "g")
    assert found is not None
    assert normalise_held_value(found.find_value("p_max_pu")) == (0.5, 0.6, 0.7)
    assert normalise_held_value(found.find_value("marginal_cost")) == (10.0, 20.0, 30.0)


@then(
    parsers.parse(
        'the call raises ValueCountError naming "{attribute}", {count:d} values '
        "and {steps:d} timesteps"
    )
)
def unregistered_then_count_refused(
    unregistered_context: UnregisteredFrameworksContext, attribute: str, count: int, steps: int
) -> None:
    error = unregistered_context.error
    assert isinstance(error, ValueCountError), repr(error)
    assert attribute in str(error)
    assert str(count) in str(error)
    assert str(steps) in str(error)


@then("reading the document raises no error")
def unregistered_then_document_read(
    unregistered_context: UnregisteredFrameworksContext,
) -> None:
    assert unregistered_context.error is None, repr(unregistered_context.error)


@then(parsers.parse('generator "{generator}" holds p_max_pu {values}'))
def unregistered_then_document_series(
    unregistered_context: UnregisteredFrameworksContext, generator: str, values: str
) -> None:
    assert unregistered_context.saved is not None
    found = unregistered_context.saved.find_component("Generator", generator)
    assert found is not None
    assert normalise_held_value(found.find_value("p_max_pu")) == tuple(ast.literal_eval(values))


def _pypsa_document_with(
    context: UnregisteredFrameworksContext, extra_component: dict[str, object]
) -> None:
    network = Network(name="doc", framework="pypsa")
    network.add_component("Bus", "a")
    document = network.model_dump()
    components = document["components"]
    assert isinstance(components, list)
    components.append(extra_component)
    context.document = document


@given(
    parsers.parse(
        'a PyPSA document holding bus "a" and a component of type "{component_type}" named "{name}"'
    )
)
def unregistered_given_pypsa_document_with_type(
    unregistered_context: UnregisteredFrameworksContext, component_type: str, name: str
) -> None:
    _pypsa_document_with(
        unregistered_context, {"component_type": component_type, "name": name, "bus": "a"}
    )


@given(
    parsers.parse(
        'a PyPSA document holding bus "a" and generator "{generator}" on bus "a" '
        'with p_nom {p_nom:f} and an attribute "{attribute}" of {value:f}'
    )
)
def unregistered_given_pypsa_document_with_attribute(
    unregistered_context: UnregisteredFrameworksContext,
    generator: str,
    p_nom: float,
    attribute: str,
    value: float,
) -> None:
    _pypsa_document_with(
        unregistered_context,
        {
            "component_type": "Generator",
            "name": generator,
            "bus": "a",
            "p_nom": p_nom,
            attribute: value,
        },
    )


@given(
    parsers.parse(
        'a PyPSA network read through parse_model from a document holding component "{name}" '
        'of type "{component_type}" and generator "{generator}" with an attribute '
        '"{attribute}" of {value:f}'
    )
)
def unregistered_given_pypsa_network_with_parts(
    unregistered_context: UnregisteredFrameworksContext,
    name: str,
    component_type: str,
    generator: str,
    attribute: str,
    value: float,
) -> None:
    _pypsa_document_with(
        unregistered_context, {"component_type": component_type, "name": name, "bus": "a"}
    )
    components = unregistered_context.document["components"]  # type: ignore[index]
    components.append(  # type: ignore[union-attr]
        {"component_type": "Generator", "name": generator, "bus": "a", attribute: value}
    )
    _store_parsed(unregistered_context, unregistered_context.document)


@when("it is saved to a project and read back")
def unregistered_when_saved_and_read_back(
    unregistered_context: UnregisteredFrameworksContext,
) -> None:
    network = unregistered_context.saved
    assert network is not None
    project = Project.create("p")
    network.project_name = "p"
    network.save(title="with undeclared parts")
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        unregistered_context.returned = project.get_network(network.name)


@then(parsers.parse("it warns once with an UndeclaredComponentWarning naming {names}"))
def unregistered_then_warned_once(
    unregistered_context: UnregisteredFrameworksContext, names: str
) -> None:
    assert unregistered_context.error is None, repr(unregistered_context.error)
    warned = [
        w
        for w in unregistered_context.caught
        if issubclass(w.category, models_errors.UndeclaredComponentWarning)
    ]
    assert len(warned) == 1, [str(w.message) for w in unregistered_context.caught]
    for quoted in names.replace(" and ", ", ").split(", "):
        assert quoted.strip('"') in str(warned[0].message)


@then(parsers.parse('component "{name}" is a generic ComponentModel holding bus "{bus}"'))
def unregistered_then_generic_with_bus(
    unregistered_context: UnregisteredFrameworksContext, name: str, bus: str
) -> None:
    assert unregistered_context.saved is not None
    found = unregistered_context.saved.find_component("DataCentre", name)
    assert type(found) is ComponentModel
    assert found.model_dump()["bus"] == bus


@then(parsers.parse('bus "{bus}" is still a typed PyPSA Bus'))
def unregistered_then_bus_typed(
    unregistered_context: UnregisteredFrameworksContext, bus: str
) -> None:
    assert unregistered_context.saved is not None
    assert isinstance(unregistered_context.saved.find_component("Bus", bus), Bus)


@then(
    parsers.parse(
        'generator "{generator}" is a generic ComponentModel holding p_nom {p_nom:f} '
        "and my_field {value:f}"
    )
)
def unregistered_then_generic_generator_with_field(
    unregistered_context: UnregisteredFrameworksContext,
    generator: str,
    p_nom: float,
    value: float,
) -> None:
    assert unregistered_context.saved is not None
    found = unregistered_context.saved.find_component("Generator", generator)
    assert type(found) is ComponentModel
    assert found.find_value("p_nom") == p_nom
    assert found.find_value("my_field") == value


@then(
    parsers.parse(
        'component "{name}" and generator "{generator}" read back with every attribute they held'
    )
)
def unregistered_then_parts_read_back(
    unregistered_context: UnregisteredFrameworksContext, name: str, generator: str
) -> None:
    read = unregistered_context.returned
    assert read is not None
    dc = read.find_component("DataCentre", name)
    gen = read.find_component("Generator", generator)
    assert type(dc) is ComponentModel
    assert dc.model_dump()["bus"] == "a"
    assert type(gen) is ComponentModel
    assert gen.model_dump()["bus"] == "a"
    assert gen.find_value("my_field") == 1.0
    assert isinstance(read.find_component("Bus", "a"), Bus)
