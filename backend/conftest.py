"""Marks the Calliope tests, which CI runs in a shard of their own.

A test is a Calliope test when its file's path names Calliope (the three Calliope
members' suites, ``tests/test_*calliope*.py``), when it is marked ``calliope`` itself, or
when it is a scenario of a feature tagged ``@calliope``. Only the Calliope shard installs
Calliope, so a Calliope test that misses all three fails on every other shard.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_BACKEND = Path(__file__).parent
_CALLIOPE = "calliope"


@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    is_installed = importlib.util.find_spec("calliope") is not None
    for item in items:
        if _CALLIOPE in item.path.relative_to(_BACKEND).as_posix():
            item.add_marker(pytest.mark.calliope)
        if not is_installed and item.get_closest_marker(_CALLIOPE) is not None:
            item.add_marker(pytest.mark.skip(reason="calliope runtime required"))
