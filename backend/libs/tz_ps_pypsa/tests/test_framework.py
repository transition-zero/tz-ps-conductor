"""Tests for PyPSAFramework.component_types."""

from __future__ import annotations

from tz_ps_pypsa import FRAMEWORK_NAME, PyPSAFramework

EXPECTED_NAMES = {
    ("Bus", "buses"),
    ("Generator", "generators"),
    ("Line", "lines"),
    ("Link", "links"),
}


def test_contains_the_expected_names() -> None:
    result = PyPSAFramework().component_types
    result_names = [ct.name for ct in result]
    assert all(name in result_names for name, _ in EXPECTED_NAMES)


def test_list_names_match_expected() -> None:
    result = PyPSAFramework().component_types
    result_dict = {ct.name: ct.list_name for ct in result}
    assert all(result_dict[name] == list_name for name, list_name in EXPECTED_NAMES)


def test_names_have_no_duplicates() -> None:
    result = PyPSAFramework().component_types
    names = [ct.name for ct in result]
    assert len(names) == len(set(names))


def test_list_names_have_no_duplicates() -> None:
    result = PyPSAFramework().component_types
    list_names = [ct.list_name for ct in result]
    assert len(list_names) == len(set(list_names))


def test_every_entry_is_scoped_to_pypsa() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.framework_name == FRAMEWORK_NAME for ct in result)


def test_every_entry_has_a_description() -> None:
    result = PyPSAFramework().component_types
    assert all(ct.description for ct in result)
