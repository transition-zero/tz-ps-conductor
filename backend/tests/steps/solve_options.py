from __future__ import annotations

from dataclasses import dataclass

import pytest
from httpx import Response
from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.support.api_client import get


@dataclass
class SolveOptionsContext:
    first: Response | None = None


@pytest.fixture
def solve_options_context() -> SolveOptionsContext:
    return SolveOptionsContext()


@when(parsers.parse('the solve options of framework "{framework}" are read'))
def _(
    lifecycle_context: LifecycleContext,
    solve_options_context: SolveOptionsContext,
    framework: str,
) -> None:
    response = get(_client(lifecycle_context), f"/api/frameworks/{framework}/solve-options")
    lifecycle_context.response = response
    solve_options_context.first = response


@then("no run is listed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert get(_client(lifecycle_context), "/api/runs").json()["total"] == 0
