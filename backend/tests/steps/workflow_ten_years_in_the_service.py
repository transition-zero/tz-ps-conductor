from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Final

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_models import ComponentKey, ComponentModel, NetworkModel, NetworkRef
from tz_ps_testing.workflow_runs import (
    TEN_YEAR_BATTERY,
    TEN_YEAR_BATTERY_LIFETIME,
    TEN_YEAR_SOLAR,
    TEN_YEAR_YEARS,
    TEN_YEARS_NAME,
    build_ten_year_timesteps_of,
    build_ten_years_workflow,
    get_finished_run,
    save_ten_year_network,
)
from tz_ps_workflow import WorkflowRun, get_workflow_run
from tz_ps_workflow.steps import SolveResult

from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.stored_workflows import save_the_ten_years_workflow
from tests.steps.workflow_runs_over_http import start_run_over_http, wait_for_the_run_to_end
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import Project

_LOAD: Final = ComponentKey(component_type="Load", name="demand")

_SOLAR: Final = ComponentKey(component_type="Generator", name=TEN_YEAR_SOLAR)

_BATTERY: Final = ComponentKey(component_type="StorageUnit", name=TEN_YEAR_BATTERY)

_ASSET_TYPES: Final = ("Generator", "StorageUnit")

_OBJECTIVE_TOLERANCE_EUR: Final = 0.01

_CAPACITY_TOLERANCE_MW: Final = 1e-6

_LEAST_BATTERY_MW: Final = 1.0

_BATTERY_OF_THE_FIRST_YEAR: Final = f"{TEN_YEAR_BATTERY}-{TEN_YEAR_YEARS.start}"

# The carry of pass 1 adds it, so pass 2 is the first pass whose network holds it, and the cut
# of pass 6 removes it, because its life of five years ends in the sixth year.
_PASSES_THAT_HOLD_THE_FIRST_BATTERY: Final = list(range(2, int(TEN_YEAR_BATTERY_LIFETIME) + 1))


@dataclass(frozen=True)
class SolvedAsset:
    component_type: str
    name: str
    p_nom: float
    build_year: float
    lifetime: float


@dataclass(frozen=True)
class SolvedYear:
    timesteps: tuple[str, ...]
    load_mw: float
    objective: float
    solar_mw: float
    battery_mw: float
    assets: tuple[SolvedAsset, ...]


@dataclass
class TenYearRunContext:
    project: str = ""
    run_id: str = ""
    answers: dict[str, list[SolvedYear]] = field(default_factory=dict)


@pytest.fixture
def ten_year_run_context() -> TenYearRunContext:
    return TenYearRunContext()


@given(parsers.parse('the ten-year networks "{first}" and "{second}" in project "{project}"'))
def _(ten_year_run_context: TenYearRunContext, first: str, second: str, project: str) -> None:
    ten_year_run_context.project = project
    Project.create(project)
    for name in (first, second):
        save_ten_year_network(project=project, name=name)


@given(parsers.parse('the proving workflow of milestone 2 is stored in project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    answered = save_the_ten_years_workflow(lifecycle_context, project)
    assert answered.status_code == 201, answered.text


@when(parsers.parse('the ten-years workflow runs through the HTTP API on "{network}" to its end'))
def _(
    lifecycle_context: LifecycleContext,
    ten_year_run_context: TenYearRunContext,
    network: str,
) -> None:
    started = start_run_over_http(
        lifecycle_context, network, project=ten_year_run_context.project, workflow=TEN_YEARS_NAME
    )
    run_id = started["id"]
    ten_year_run_context.run_id = run_id

    ended = wait_for_the_run_to_end(lifecycle_context, run_id)
    assert ended["status"] == "succeeded", ended
    ten_year_run_context.answers["service"] = _read_each_year(get_workflow_run(run_id))


@when(
    parsers.parse(
        'the same ten-years workflow runs through the fluent API on "{network}" to its end'
    )
)
def _(ten_year_run_context: TenYearRunContext, network: str) -> None:
    project = ten_year_run_context.project
    base = NetworkRef(project=project, name=network)
    run = get_finished_run(
        build_ten_years_workflow().run(project=project, base=base), seconds=TIMEOUT_SECONDS
    )
    assert str(run.get_status()) == "succeeded", run.get_status()
    ten_year_run_context.answers["notebook"] = _read_each_year(run)


def _read_each_year(run: WorkflowRun) -> list[SolvedYear]:
    return [_read_year(run, number) for number in range(1, len(TEN_YEAR_YEARS) + 1)]


def _read_year(run: WorkflowRun, number: int) -> SolvedYear:
    result = run.get_step_output(f"years/{number}/solve")
    assert isinstance(result, SolveResult), result
    assert result.objective is not None, f"pass {number} solved {result}"
    model = result.network.model
    return SolvedYear(
        timesteps=tuple(model.timesteps),
        load_mw=_read_number(model, _LOAD, "p_set", 0.0),
        objective=result.objective,
        solar_mw=_read_number(model, _SOLAR, "p_nom_opt", 0.0),
        battery_mw=_read_number(model, _BATTERY, "p_nom_opt", 0.0),
        assets=_list_assets(model),
    )


def _read_number(model: NetworkModel, key: ComponentKey, attribute: str, absent: float) -> float:
    """``absent`` is the value PyPSA reads for an attribute that a component leaves unset."""
    value = model.find_value(key, attribute)
    return value if isinstance(value, float) else absent


def _list_assets(model: NetworkModel) -> tuple[SolvedAsset, ...]:
    assets = [
        SolvedAsset(
            component.component_type,
            component.name,
            _read_own_number(component, "p_nom", 0.0),
            _read_own_number(component, "build_year", 0.0),
            _read_own_number(component, "lifetime", math.inf),
        )
        for component in model.components
        if component.component_type in _ASSET_TYPES
    ]
    return tuple(sorted(assets, key=lambda asset: (asset.component_type, asset.name)))


def _read_own_number(component: ComponentModel, attribute: str, absent: float) -> float:
    value = component.find_value(attribute)
    return value if isinstance(value, float) else absent


@then("the ten-year run in the service gives the answer the run from the notebook gives")
def _(ten_year_run_context: TenYearRunContext) -> None:
    answers = ten_year_run_context.answers

    passes = zip(answers["service"], answers["notebook"], strict=True)
    for number, (service, notebook) in enumerate(passes, start=1):
        _validate_one_year_agrees(service, notebook, number)


def _validate_one_year_agrees(service: SolvedYear, notebook: SolvedYear, number: int) -> None:
    """Decision 13 of the design: the objective within 0.01 EUR, the capacity that the solve
    built within 1e-6 MW, and each asset of the year's network by name, with its capacity
    within 1e-6 MW and its build year and its life exactly."""
    assert service.timesteps == notebook.timesteps, number
    assert service.load_mw == pytest.approx(notebook.load_mw, abs=_CAPACITY_TOLERANCE_MW), number
    assert service.objective == pytest.approx(notebook.objective, abs=_OBJECTIVE_TOLERANCE_EUR), (
        number,
        service.objective,
        notebook.objective,
    )
    service_built = [service.solar_mw, service.battery_mw]
    notebook_built = [notebook.solar_mw, notebook.battery_mw]
    assert service_built == pytest.approx(notebook_built, abs=_CAPACITY_TOLERANCE_MW), (
        number,
        service_built,
        notebook_built,
    )
    _validate_the_assets_agree(service.assets, notebook.assets, number)


def _validate_the_assets_agree(
    service: tuple[SolvedAsset, ...], notebook: tuple[SolvedAsset, ...], number: int
) -> None:
    assert [asset.name for asset in service] == [asset.name for asset in notebook], number
    for ours, theirs in zip(service, notebook, strict=True):
        assert ours.p_nom == pytest.approx(theirs.p_nom, abs=_CAPACITY_TOLERANCE_MW), (
            number,
            ours,
            theirs,
        )
        assert (ours.build_year, ours.lifetime) == (theirs.build_year, theirs.lifetime), (
            number,
            ours,
            theirs,
        )


@then("the run in the service solved all ten years")
def _(ten_year_run_context: TenYearRunContext) -> None:
    years = ten_year_run_context.answers["service"]

    expected = [build_ten_year_timesteps_of(year) for year in TEN_YEAR_YEARS]
    assert [solved.timesteps for solved in years] == expected, years


@then("the run in the service built a battery in every year, and retired the first one")
def _(ten_year_run_context: TenYearRunContext) -> None:
    years = ten_year_run_context.answers["service"]

    built = [solved.battery_mw for solved in years]
    assert all(megawatts > _LEAST_BATTERY_MW for megawatts in built), built
    holders = [
        number
        for number, solved in enumerate(years, start=1)
        if any(asset.name == _BATTERY_OF_THE_FIRST_YEAR for asset in solved.assets)
    ]
    assert holders == _PASSES_THAT_HOLD_THE_FIRST_BATTERY, holders
