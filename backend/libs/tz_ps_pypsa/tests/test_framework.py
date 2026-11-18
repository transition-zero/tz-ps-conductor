"""Tests for PyPSAFramework.component_types."""

from __future__ import annotations

from tz_ps_models import TypeGlyph, TypeVisibility
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework


def test_every_entry_is_scoped_to_pypsa() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.framework_name == FRAMEWORK_NAME for ct in result)


def test_every_entry_has_a_description() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.description for ct in result)


def test_energy_is_counted_by_the_generators_weighting_pypsa_declares() -> None:
    # Arrange
    framework = PyPSAFramework()

    # Act
    name = framework.energy_weighting_name

    # Assert
    assert name == "generators"
    assert name in framework.snapshot_weighting_names


def test_each_type_is_drawn_ordered_and_listed_as_the_overview_lists_it() -> None:
    # Act
    displays = {
        ct.url_token: (ct.display.glyph, ct.display.rank, ct.display.visibility)
        for ct in PyPSAFramework().component_types
    }

    # Assert
    assert displays == {
        "buses": (TypeGlyph.NODE, 10, TypeVisibility.ALWAYS),
        "lines": (TypeGlyph.LINE, 20, TypeVisibility.ALWAYS),
        "links": (TypeGlyph.LINK, 30, TypeVisibility.WHEN_PRESENT),
        "transformers": (TypeGlyph.TRANSFORMER, 40, TypeVisibility.WHEN_PRESENT),
        "generators": (TypeGlyph.GENERATOR, 50, TypeVisibility.ALWAYS),
        "loads": (TypeGlyph.LOAD, 60, TypeVisibility.ALWAYS),
        "storage_units": (TypeGlyph.STORAGE_UNIT, 70, TypeVisibility.ALWAYS),
        "stores": (TypeGlyph.STORE, 80, TypeVisibility.WHEN_PRESENT),
        "carriers": (TypeGlyph.CARRIER, 90, TypeVisibility.ON_EXPAND),
        "global_constraints": (TypeGlyph.CONSTRAINT, 100, TypeVisibility.ON_EXPAND),
        "shunt_impedances": (TypeGlyph.SHUNT, 110, TypeVisibility.ON_EXPAND),
        "processes": (TypeGlyph.PROCESS, 120, TypeVisibility.ON_EXPAND),
        "shapes": (TypeGlyph.SHAPE, 130, TypeVisibility.ON_EXPAND),
        "line_types": (TypeGlyph.STANDARD_TYPE, 140, TypeVisibility.ON_EXPAND),
        "transformer_types": (TypeGlyph.STANDARD_TYPE, 150, TypeVisibility.ON_EXPAND),
    }
