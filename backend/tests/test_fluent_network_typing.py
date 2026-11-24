"""The annotations here are the assertions: a line with no `type: ignore` must type-check
under mypy strict, so each form of each merged method has to resolve to the overload
that returns the annotated type.
"""

from __future__ import annotations

from typing import assert_type

import tz_ps_pypsa
from tz_ps_models import AttributeFailure, ComponentModel
from tz_ps_models.values import CurvePoints
from tz_ps_pypsa.models import Bus, Generator

from tz_ps_conductor import ComponentHandle
from tz_ps_conductor.network import Network


def test_each_merged_method_type_checks_in_both_forms() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    by_type: Network = network.add_component("Bus", "a", v_nom=110.0)
    by_model: Network = network.add_component(Bus(name="b"))
    replaced_by_type: Network = network.add_or_replace_component("Bus", "a", v_nom=400.0)
    replaced_by_model: Network = network.add_or_replace_component(Bus(name="b", v_nom=1.0))
    absent_by_type: ComponentModel | None = network.remove_component_if_present("Bus", "ghost")
    absent_by_model: Bus | None = network.remove_component_if_present(Bus(name="ghost"))
    removed_by_model: Bus = network.remove_component(Bus(name="b"))
    removed_by_type: ComponentModel = network.remove_component("Bus", "a")

    assert by_type is by_model is replaced_by_type is replaced_by_model is network
    assert absent_by_type is None and absent_by_model is None
    assert removed_by_model.name == "b"
    assert removed_by_type.name == "a"


def test_set_curve_takes_each_curve_points_form() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Generator", "g", bus="a")
    floats: dict[float, float] = {0.0: 0.0, 500.0: 400.0}
    strings: dict[str, float] = {"0": 0.0, "500": 400.0}
    points: CurvePoints = floats

    handle = network.get_component_handle("Generator", "g")
    chained = handle.set_curve(capital_cost={0: 0.0, 500: 400.0}).set_curve(capital_cost=floats)
    chained.set_curve(capital_cost=strings).set_curve(capital_cost=points)

    assert chained is handle


def test_a_curve_read_with_find_curve_can_be_written_back_with_set_curve() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Generator", "g", bus="a")
    handle = network.get_component_handle("Generator", "g")
    handle.set_curve(capital_cost={0.0: 0.0, 500.0: 400.0})

    curve = handle.find_curve("capital_cost")
    assert curve is not None
    handle.set_curve(capital_cost=curve)

    assert handle.find_curve("capital_cost") == {0.0: 0.0, 500.0: 400.0}


def test_a_handle_reached_by_class_is_typed_by_it() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Generator", "wind", bus="a")

    assert_type(network.get_component_handle(Generator, "wind").component, Generator)
    assert_type(network.get_component_handle("Generator", "wind").component, ComponentModel)


def _tweak(handle: ComponentHandle[ComponentModel]) -> ComponentModel:
    return handle.component


def test_a_handle_of_a_subclass_is_accepted_as_a_handle_of_the_base() -> None:
    network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Generator", "wind", bus="a")
    handle: ComponentHandle[Generator] = network.get_component_handle(Generator, "wind")

    assert _tweak(handle) is handle.component


def test_attribute_failure_is_imported_from_tz_ps_models_only() -> None:
    import tz_ps_conductor.errors

    assert AttributeFailure.__module__ == "tz_ps_models.errors"
    assert not hasattr(tz_ps_conductor.errors, "AttributeFailure")
