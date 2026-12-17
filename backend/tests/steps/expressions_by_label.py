from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_models import (
    ConstraintCheckError,
    DerivedValue,
    NetworkKey,
    Panel,
    PanelQuery,
    RunValuesQuery,
    ViewContent,
)
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.grouped_values import build_value_query

from tests.steps.network_dimensions import ScenariosContext, _network_of
from tests.steps.pypsa_stochastic_solve import StochasticSolveContext, _run_of, _solved_of
from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_runner, get_series_staging_space, get_warehouse
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.tidy_up_jobs import (
    _TRIED_AND_UNANSWERED,
    QUERY_ANSWERS_JOB,
    MissingAnswer,
    TidyUpJobs,
    TidyUpPace,
)
from tz_ps_conductor.views import NetworkViews

_TOLERANCE = 1e-6


@dataclass
class LabelExpressionsContext:
    total: float | None = None
    refusal: Exception | None = None
    panel: Panel | None = None
    missing: MissingAnswer | None = None


@pytest.fixture
def label_expressions_context() -> LabelExpressionsContext:
    return LabelExpressionsContext()


@given(
    parsers.re(
        r'the scenarios network holds the derived value "(?P<name>\w+)" as (?P<expression>.+)$'
    )
)
def label_expressions_given_a_derived_value(
    scenarios_context: ScenariosContext, name: str, expression: str
) -> None:
    _network_of(scenarios_context).derived_values = [{"name": name, "expression": expression}]


@then(parsers.re(r'the derived value answers a problem that names "(?P<text>.+)"$'))
def label_expressions_then_a_problem(label_reads_response: Response, text: str) -> None:
    (held,) = label_reads_response.json()["derived_values"]
    assert held["value"] is None, held
    assert text in held["problem"]["message"], held


def _calculate_total(cells: Any) -> float:
    (total,) = cells.calculate_totals()
    assert total is not None
    return float(total)


@when(
    parsers.re(
        r"the library works out (?P<expression>.+) at the coordinates (?P<coordinates>\{.*\})$"
    )
)
def label_expressions_when_the_library_works_out(
    scenarios_context: ScenariosContext,
    label_expressions_context: LabelExpressionsContext,
    expression: str,
    coordinates: str,
) -> None:
    project = Project.get(scenarios_context.project_name)
    try:
        results = project.calculate_derived_values(
            _network_of(scenarios_context).name,
            derived_values=[DerivedValue(name="asked", expression=expression)],
            coordinates=json.loads(coordinates),
        )
    except LabelRequiredError as refusal:
        label_expressions_context.refusal = refusal
        return
    (held,) = results.results
    assert held.problem is None, held.problem
    assert held.cells is not None
    label_expressions_context.total = _calculate_total(held.cells)


@when(parsers.re(r"the solved network works out (?P<expression>.+)$"))
def label_expressions_when_the_network_works_out(
    stochastic_solve_context: StochasticSolveContext,
    label_expressions_context: LabelExpressionsContext,
    expression: str,
) -> None:
    try:
        cells = _solved_of(stochastic_solve_context).calculate_derived_value(expression)
    except ConstraintCheckError as refusal:
        label_expressions_context.refusal = refusal
        return
    label_expressions_context.total = _calculate_total(cells)


@when(
    parsers.re(
        r'the library reads the measure "(?P<measure>\w+)" through the '
        r"(?P<owner>project|runner) at the coordinates (?P<coordinates>\{.*\})$"
    )
)
def label_expressions_when_the_library_reads_a_measure(
    scenarios_context: ScenariosContext,
    stochastic_solve_context: StochasticSolveContext,
    label_expressions_context: LabelExpressionsContext,
    measure: str,
    owner: str,
    coordinates: str,
) -> None:
    query = RunValuesQuery(
        names=frozenset({measure}), group_by=(), coordinates=json.loads(coordinates)
    )
    try:
        if owner == "project":
            table = Project.get(scenarios_context.project_name).read_run_values(
                _network_of(scenarios_context).name, query
            )
        else:
            table = get_runner().read_run_values(_run_of(stochastic_solve_context).run_id, query)
    except LabelRequiredError as refusal:
        label_expressions_context.refusal = refusal
        return
    (group,) = table.groups
    label_expressions_context.total = group.total


@then(parsers.parse("the library derived value answers {value:g}"))
@then(parsers.parse("the library measure totals {value:g}"))
def label_expressions_then_the_library_answers(
    label_expressions_context: LabelExpressionsContext, value: float
) -> None:
    assert label_expressions_context.refusal is None, label_expressions_context.refusal
    assert label_expressions_context.total == pytest.approx(value, rel=_TOLERANCE)


@then(parsers.parse('the library refuses the read as needing a label of "{dimension}"'))
def label_expressions_then_the_library_needs_a_label(
    label_expressions_context: LabelExpressionsContext, dimension: str
) -> None:
    refusal = label_expressions_context.refusal
    assert isinstance(refusal, LabelRequiredError), refusal
    assert repr(dimension) in str(refusal), refusal


@then(parsers.re(r'the library refuses the formula with a problem that names "(?P<text>.+)"$'))
def label_expressions_then_the_library_refuses_the_formula(
    label_expressions_context: LabelExpressionsContext, text: str
) -> None:
    refusal = label_expressions_context.refusal
    assert isinstance(refusal, ConstraintCheckError), refusal
    assert text in refusal.message, refusal.message


@then(parsers.parse("the values body answers the mean over time {value:g}"))
@then(parsers.parse("the values body answers the one value {value:g}"))
def label_expressions_then_the_values_total(label_reads_response: Response, value: float) -> None:
    (series,) = label_reads_response.json()["series"]
    (held,) = series["values"]
    assert held == pytest.approx(value, rel=_TOLERANCE), series


@given(parsers.re(r"the scenarios network shows a panel of (?P<expression>.+)$"))
def label_expressions_given_a_panel(
    scenarios_context: ScenariosContext,
    label_expressions_context: LabelExpressionsContext,
    expression: str,
) -> None:
    key = NetworkKey(
        project=scenarios_context.project_name, name=_network_of(scenarios_context).name
    )
    panel = Panel(id="p1", query=PanelQuery(expression=expression), display={})
    NetworkViews(get_warehouse().views, key).add(
        ViewContent(name="Overview", display={}, panels=(panel,))
    )
    label_expressions_context.panel = panel


@when("the answers job works the panel out")
def label_expressions_when_the_answers_job_runs(
    label_expressions_context: LabelExpressionsContext,
) -> None:
    job = TidyUpJobs(
        Project.build_factory(get_warehouse(), get_series_staging_space()),
        ReadBudget(ReadLimits().budget_bytes),
        TidyUpPace(),
    )
    label_expressions_context.missing = job.find_next_missing_answer()
    assert label_expressions_context.missing is not None
    job.clear_the_walk()
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True


@then("the panel is stored as tried and holds no answer")
def label_expressions_then_the_panel_is_tried(
    label_expressions_context: LabelExpressionsContext,
) -> None:
    missing = label_expressions_context.missing
    assert missing is not None
    held = get_warehouse().networks.find_query_answer(
        missing.key, missing.digest, version_id=missing.version_id
    )
    assert held == _TRIED_AND_UNANSWERED, held


@then(parsers.parse("the stored answer of the panel is {value:g}"))
def label_expressions_then_the_stored_answer(
    scenarios_context: ScenariosContext,
    label_expressions_context: LabelExpressionsContext,
    value: float,
) -> None:
    panel = label_expressions_context.panel
    assert panel is not None and panel.query is not None
    project = Project.get(scenarios_context.project_name)
    planned = project.read_value_plan(
        _network_of(scenarios_context).name, build_value_query(panel.query)
    )
    stored = project.find_stored_values(planned)
    assert stored is not None
    (series,) = stored.series
    (held,) = series.values
    assert held == pytest.approx(value, rel=_TOLERANCE), stored
