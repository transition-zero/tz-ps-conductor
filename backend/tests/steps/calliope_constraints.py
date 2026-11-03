from __future__ import annotations

import math

from pytest_bdd import parsers, then, when

from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.calliope_solve import CalliopeSolveContext, _read_results, update_in_a_batch


@when(parsers.parse('the Global\'s math is set to "{content}"'))
def _(lifecycle_context: LifecycleContext, content: str) -> None:
    lifecycle_context.response = update_in_a_batch(
        lifecycle_context, "globals", "global", {"math": content}
    )


@then(
    parsers.parse(
        'the Calliope run\'s results report the constraints "{binding}" binding and '
        '"{slack}" not binding, each with a dual'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_solve_context: CalliopeSolveContext,
    binding: str,
    slack: str,
) -> None:
    reported = _read_results(lifecycle_context, calliope_solve_context)["constraints"]
    assert [(item["name"], item["binding"]) for item in reported] == [
        (binding, True),
        (slack, False),
    ], reported
    assert all(math.isfinite(item["dual"]) for item in reported), reported
