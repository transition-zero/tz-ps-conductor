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


@then(
    parsers.parse(
        'the Calliope run\'s results report "{name}" binding at {binding:d} of {timesteps:d} '
        "timesteps, with a dual at each"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    calliope_solve_context: CalliopeSolveContext,
    name: str,
    binding: int,
    timesteps: int,
) -> None:
    reported = _read_results(lifecycle_context, calliope_solve_context)["constraints"]
    (found,) = [item for item in reported if item["name"] == name]
    assert found["binding"]["dimensions"] == ["time"], found
    (binding_row,) = found["binding"]["rows"]
    assert len(binding_row["values"]) == timesteps, found
    assert binding_row["total"] == binding, found
    (dual_row,) = found["dual"]["rows"]
    assert all(math.isfinite(value) for value in dual_row["values"]), found


@then(parsers.parse('the Calliope run\'s results list "{name}" with no cells and no dual'))
def _(
    lifecycle_context: LifecycleContext,
    calliope_solve_context: CalliopeSolveContext,
    name: str,
) -> None:
    reported = _read_results(lifecycle_context, calliope_solve_context)["constraints"]
    (found,) = [item for item in reported if item["name"] == name]
    assert found["binding"] == {"dimensions": [], "rows": []}, found
    assert found["dual"] is None, found
