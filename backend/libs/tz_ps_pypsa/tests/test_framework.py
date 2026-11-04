"""Tests for PyPSAFramework.component_types."""

from __future__ import annotations

from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework


def test_every_entry_is_scoped_to_pypsa() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.framework_name == FRAMEWORK_NAME for ct in result)


def test_every_entry_has_a_description() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.description for ct in result)
