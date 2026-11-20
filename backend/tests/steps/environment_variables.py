from __future__ import annotations

import pytest
from pytest_bdd import given, parsers

from tz_ps_conductor.dependencies import clear_dependencies


@given(parsers.parse('the environment variable "{name}" is "{value}"'))
def _(monkeypatch: pytest.MonkeyPatch, name: str, value: str) -> None:
    monkeypatch.setenv(name, value)
    clear_dependencies()
