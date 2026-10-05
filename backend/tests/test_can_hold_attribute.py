from __future__ import annotations

from tz_ps_models import ComponentModel
from tz_ps_pypsa.models import Generator, Link, Process


def test_a_generated_model_holds_exactly_the_attributes_it_declares() -> None:
    assert Generator.can_hold_attribute("p_nom")
    assert not Generator.can_hold_attribute("p_nomm")
    assert not Generator.can_hold_attribute("efficiency2")


def test_the_fields_that_are_not_attributes_are_never_held() -> None:
    assert not Generator.can_hold_attribute("name")
    assert not Generator.can_hold_attribute("component_type")
    assert not Generator.can_hold_attribute("unmapped")
    assert not ComponentModel.can_hold_attribute("name")


def test_a_generic_component_holds_any_attribute() -> None:
    assert ComponentModel.can_hold_attribute("anything_at_all")


def test_an_expanded_port_is_held_by_a_multi_port_model() -> None:
    assert Link.can_hold_attribute("efficiency2")
    assert Link.can_hold_attribute("bus3")
    assert not Link.can_hold_attribute("efficiency02")
    assert not Link.can_hold_attribute("efficiency2x")
    assert Process.can_hold_attribute("rate2")
    assert not Process.can_hold_attribute("bus02")


def test_a_generic_component_holds_no_private_name() -> None:
    assert not ComponentModel.can_hold_attribute("_explicit_parameters")
    assert not ComponentModel.can_hold_attribute("_private")
