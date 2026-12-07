"""The index an edit run keeps of the values its edits set."""

from __future__ import annotations

from tz_ps_conductor.component_edits import _ValueSet, _ValuesSetByComponent


def _build_value_set(component_name: str, attribute: str) -> _ValueSet:
    return _ValueSet(0, "Generator", component_name, component_name, attribute)


def test_a_component_answers_the_values_its_own_edits_set() -> None:
    # Arrange
    gas, wind = _build_value_set("gas", "p_nom"), _build_value_set("wind", "p_nom")
    held = _ValuesSetByComponent()
    held.add_every_value_set([gas, wind])

    # Act, Assert
    assert held.list_values_set_of("Generator", "gas") == [gas]


def test_a_rename_moves_the_values_set_to_the_new_name() -> None:
    # Arrange
    gas = _build_value_set("gas", "p_nom")
    held = _ValuesSetByComponent()
    held.add_every_value_set([gas])

    # Act
    held.set_the_component_name("Generator", "gas", "gas_2")

    # Assert
    assert held.list_values_set_of("Generator", "gas") == []
    assert held.list_values_set_of("Generator", "gas_2") == [gas]
    assert gas.component_name == "gas_2"


def test_a_delete_leaves_the_values_set_in_the_order_they_were_set() -> None:
    """A refusal is reported against the edit that set the value, so a deleted component's
    entries stay in the order, naming no component."""
    # Arrange
    gas, wind = _build_value_set("gas", "p_nom"), _build_value_set("wind", "p_nom")
    held = _ValuesSetByComponent()
    held.add_every_value_set([gas, wind])

    # Act
    held.set_the_component_name("Generator", "gas", None)

    # Assert
    assert held.list_values_set_of("Generator", "gas") == []
    assert held.list_every_value_set() == [gas, wind]
    assert gas.component_name is None
