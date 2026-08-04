"""The member is installed, typed, and reachable in isolation."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import tz_ps_durable_runner


def test_package_ships_py_typed() -> None:
    assert (Path(tz_ps_durable_runner.__file__).parent / "py.typed").is_file()


def test_dbos_is_available_to_this_member() -> None:
    assert importlib.util.find_spec("dbos") is not None
