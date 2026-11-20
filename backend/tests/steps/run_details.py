"""The run detail wordings that other features in this folder still use. The steps here
share ``lifecycle_context`` with api_lifecycle.py."""

from __future__ import annotations

from pytest_bdd import given, parsers, then
from tz_ps_datawarehouse import DurableRunStore
from tz_ps_models import OBJECTIVE, SOLVE_TIME, SeriesIdentity
from tz_ps_ports import NetworkHandover
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_lifecycle import LifecycleContext, _body, _start_with_solver
from tests.support.api_client import SNAPSHOT


def _parse_objective(value: str) -> float | str:
    return value if value in ("Infinity", "-Infinity", "NaN") else float(value)


@given(
    parsers.parse(
        'a running API whose solver reports an objective of "{objective}" in {seconds:g} seconds'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    objective: str,
    seconds: float,
) -> None:
    def write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata={OBJECTIVE: _parse_objective(objective), SOLVE_TIME: seconds},
            timesteps=(SNAPSHOT,),
            series={SeriesIdentity("Generator", "gas", "p"): (30.0,)},
        )

    _start_with_solver(lifecycle_context, run_store, write)


@then("the run reports no objective and no solve time")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (None, None), run


@then(parsers.parse('the run reports failure reason "{reason}" and error "{error}"'))
def _(lifecycle_context: LifecycleContext, reason: str, error: str) -> None:
    run = _body(lifecycle_context)
    assert (run["failure_reason"], run["error"]) == (reason, error), run
