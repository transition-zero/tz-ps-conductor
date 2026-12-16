"""Tests for PyPSAFramework.component_types."""

from __future__ import annotations

import subprocess
import sys

from tz_ps_models import TypeGlyph, TypeVisibility
from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework
from tz_ps_pypsa.registry.type_display import DISPLAY_BY_URL_TOKEN
from tz_ps_testing.type_sections import list_section_problems


def test_importing_the_package_does_not_load_pandas() -> None:
    # A child process, because another test of this run may already have imported pandas.
    result = subprocess.run(
        [sys.executable, "-c", "import sys, tz_ps_pypsa; print('pandas' in sys.modules)"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "False"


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
        component_type.url_token: (
            component_type.display.glyph,
            component_type.display.rank,
            component_type.display.visibility,
        )
        for component_type in PyPSAFramework().component_types
    }

    # Assert
    assert displays == {
        "buses": (TypeGlyph.NODE, 10, TypeVisibility.ALWAYS),
        "lines": (TypeGlyph.LINE, 20, TypeVisibility.ALWAYS),
        "links": (TypeGlyph.LINK, 30, TypeVisibility.ALWAYS),
        "transformers": (TypeGlyph.TRANSFORMER, 40, TypeVisibility.WHEN_PRESENT),
        "generators": (TypeGlyph.GENERATOR, 50, TypeVisibility.ALWAYS),
        "loads": (TypeGlyph.LOAD, 60, TypeVisibility.ALWAYS),
        "storage_units": (TypeGlyph.STORAGE_UNIT, 70, TypeVisibility.ALWAYS),
        "stores": (TypeGlyph.STORE, 80, TypeVisibility.ALWAYS),
        "carriers": (TypeGlyph.CARRIER, 90, TypeVisibility.ALWAYS),
        "global_constraints": (TypeGlyph.CONSTRAINT, 100, TypeVisibility.ALWAYS),
        "shunt_impedances": (TypeGlyph.SHUNT, 110, TypeVisibility.ON_EXPAND),
        "processes": (TypeGlyph.PROCESS, 35, TypeVisibility.ON_EXPAND),
        "shapes": (TypeGlyph.SHAPE, 130, TypeVisibility.ON_EXPAND),
        "line_types": (TypeGlyph.STANDARD_TYPE, 140, TypeVisibility.ON_EXPAND),
        "transformer_types": (TypeGlyph.STANDARD_TYPE, 150, TypeVisibility.ON_EXPAND),
    }


def test_the_display_table_names_every_pypsa_type_and_no_other() -> None:
    # Act
    url_tokens = {component_type.url_token for component_type in PyPSAFramework().component_types}

    # Assert
    assert DISPLAY_BY_URL_TOKEN.keys() == url_tokens


def test_each_section_carries_one_rank_and_each_parent_sits_in_its_childs_section() -> None:
    # Act
    problems = list_section_problems(PyPSAFramework().component_types)

    # Assert
    assert problems == []


def test_money_is_counted_by_a_weighting_pypsa_declares() -> None:
    framework = PyPSAFramework()

    assert framework.money_weighting_name in framework.snapshot_weighting_names
