from __future__ import annotations

import pytest
from pytest_bdd import parsers, then, when
from tz_ps_models import OBJECTIVE

from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.calliope_solve import _NETWORK, CalliopeSolveContext, _project
from tests.steps.derived_value_results import _get_cells, _get_only_row


@when("the Calliope run is the run read")
def _(lifecycle_context: LifecycleContext, calliope_solve_context: CalliopeSolveContext) -> None:
    lifecycle_context.run_id = calliope_solve_context.run_id


@then(
    parsers.parse(
        'derived value "{name}" of "{component}" is Calliope\'s own systemwide capacity '
        'factor of "{tech}"'
    )
)
def _(lifecycle_context: LifecycleContext, name: str, component: str, tech: str) -> None:
    solved = _project().get_results(_NETWORK).model
    (held,) = [found for found in solved.list_components("Tech") if found.name == tech]
    expected = held.find_value("systemwide_capacity_factor[carriers=power]")
    (row,) = [
        row for row in _get_cells(lifecycle_context, name)["rows"] if row["component"] == component
    ]
    assert row["total"] == pytest.approx(expected), (row, expected)


@then(parsers.parse('derived value "{name}" is the Calliope run\'s objective'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    objective = _project().get_results(_NETWORK).model.metadata[OBJECTIVE]
    assert _get_only_row(lifecycle_context, name, [])["total"] == pytest.approx(objective)
