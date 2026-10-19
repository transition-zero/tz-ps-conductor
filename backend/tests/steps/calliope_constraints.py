from __future__ import annotations

import json
import math

from pytest_bdd import parsers, then, when

from tests.steps.api_client import components_url
from tests.steps.api_lifecycle import LifecycleContext, _client
from tests.steps.calliope_solve import CalliopeSolveContext, _read_results


@when(parsers.parse('the Global\'s math is set to "{content}"'))
def _(lifecycle_context: LifecycleContext, content: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).patch(
        f"{components_url('globals')}/global",
        content=json.dumps({"math": content}).encode("utf-8"),
        headers={"Content-Type": "application/merge-patch+json"},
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
