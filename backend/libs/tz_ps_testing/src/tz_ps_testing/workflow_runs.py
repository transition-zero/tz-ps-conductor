from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Final

from pydantic import JsonValue
from tz_ps_models import NetworkRef, ObjectKey, StepStatus, VersionId
from tz_ps_ports import ObjectStore
from tz_ps_workflow import (
    All,
    Any,
    Branch,
    Equal,
    LoopBody,
    LoopInput,
    LoopItem,
    Not,
    NotEqual,
    Output,
    PassNumber,
    Previous,
    Var,
    Workflow,
    WorkflowRun,
)
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    OnInfeasible,
    Scale,
    add_built_assets,
    add_constraint,
    calculate,
    check_predicate,
    list_years,
    load,
    remove_constraint,
    save,
    slice_year,
    solve,
    update_component,
    update_constraint,
)

from tz_ps_conductor import Network, Project

RUN_SECONDS: Final = 30.0

RUN_PROJECT: Final = "Demo"

TEN_YEARS_NAME: Final = "ten-years"

TEN_YEARS_TITLE: Final = "Solve the data centre one year at a time"

WIND_MW: Final = 'sum(Generator[carrier="wind"].p_nom)'
GAS_SHARE: Final = 'sum(Generator[carrier="gas"].p) / sum(Load.p_set)'

# The JSON form of build_raise_gas_workflow(), the sample of GET /workflow-runs/{id}/graph in
# docs/specs/2026-11-04-watch-a-workflow-run-design.md.
RAISE_GAS_FORM: Final[dict[str, JsonValue]] = {
    "name": "raise-gas",
    "variables": [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {"name": "step_mw", "type": "float", "default": 20.0},
        {"name": "max_passes", "type": "int", "default": 10},
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {
            "kind": "step",
            "id": "check-gas",
            "step": "workflow.check",
            "keywords": {"has_component": {"component_type": "Generator", "name": "gas"}},
        },
        {
            "kind": "loop_until",
            "id": "raise-loop",
            "max_passes": {"$var": "max_passes"},
            "on_limit": "stop",
            "body": [
                {
                    "kind": "step",
                    "id": "solve",
                    "step": "workflow.solve",
                    "keywords": {"on_infeasible": "continue"},
                },
                {
                    "kind": "finished_when",
                    "condition": {"$output": "solve", "attributes": ["is_feasible"]},
                    "value": {"$output": "solve", "attributes": ["network"]},
                },
                {
                    "kind": "step",
                    "id": "raise",
                    "step": "workflow.change",
                    "input": {"$loop_input": {}},
                    "keywords": {
                        "component_type": "Generator",
                        "name": "gas",
                        "p_nom": {"$add": {"$var": "step_mw"}},
                    },
                },
            ],
        },
        {
            "kind": "step",
            "id": "save",
            "step": "workflow.save",
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}


# The JSON form of build_ten_years_workflow(). The sample of the POST in
# docs/specs/2026-11-11-workflow-loop-over-a-list-design.md also gives each input that a step
# reads by default, and leaves out an empty "attributes" and the framework of "base".
TEN_YEARS_FORM: Final[dict[str, JsonValue]] = {
    "name": TEN_YEARS_NAME,
    "variables": [
        {"name": "base", "type": "NetworkRef", "framework": "pypsa"},
        {"name": "load_growth", "type": "float", "default": 1.05},
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {"kind": "step", "id": "years-of-base", "step": "workflow.list_years"},
        {
            "kind": "for_each",
            "id": "years",
            "start": {"$output": "load", "attributes": []},
            "items": {"$output": "years-of-base", "attributes": []},
            "body": [
                {
                    "kind": "step",
                    "id": "cut-year",
                    "step": "workflow.slice_year",
                    "keywords": {"year": {"$loop_item": {}}},
                },
                {"kind": "step", "id": "solve", "step": "workflow.solve"},
                {
                    "kind": "step",
                    "id": "carry",
                    "step": "workflow.add_built_assets",
                    "input": {"$loop_input": {}},
                    "keywords": {
                        "solved": {"$output": "solve", "attributes": ["network"]},
                        "year": {"$loop_item": {}},
                    },
                },
                {
                    "kind": "step",
                    "id": "grow-load",
                    "step": "workflow.change",
                    "keywords": {
                        "component_type": "Load",
                        "name": "demand",
                        "p_set": {"$scale": {"$var": "load_growth"}},
                    },
                },
            ],
        },
    ],
}


def create_run_project() -> Project:
    return Project.create(RUN_PROJECT)


PROVING_HOURS: Final = 24

PROVING_PEAK_HOUR: Final = 18

PROVING_PEAK_MW: Final = 100.0

PROVING_BASE_MW: Final = 60.0

PROVING_GAS_PRICE: Final = 50.0

PROVING_FIRST_GAS_MW: Final = 30.0

TEN_YEAR_YEARS: Final = range(2025, 2035)

# One hour of sun between two dark hours, so the sun hour must charge the battery that the
# dark hours need. Three hours of a year keep each solve of a year short.
TEN_YEAR_HOURS: Final = (0, 12, 23)

TEN_YEAR_SUN_HOUR: Final = 12

TEN_YEAR_LOAD_MW: Final = 100.0

# Under the load, so each dark hour of every year needs the battery.
TEN_YEAR_GRID_MW: Final = 90.0

TEN_YEAR_GRID_PRICE: Final = 120.0

TEN_YEAR_BATTERY_HOURS: Final = 4.0

TEN_YEAR_BATTERY_LIFETIME: Final = 5.0

TEN_YEAR_SOLAR: Final = "solar"

TEN_YEAR_BATTERY: Final = "battery"

_BUS: Final = "bus"

_DEMAND: Final = "demand"

_GRID: Final = "grid"

_DISCOUNT_RATE: Final = 0.05

_COST_YEARS: Final = 25

_SOLAR_COST_OF_A_MW: Final = 400_000.0

_BATTERY_COST_OF_A_MW: Final = 170_000.0

_BATTERY_COST_OF_A_MWH: Final = 150_000.0


def _calculate_annuity(rate: float, years: int) -> float:
    return rate / (1.0 - 1.0 / (1.0 + rate) ** years)


_SOLAR_COST: Final = _calculate_annuity(_DISCOUNT_RATE, _COST_YEARS) * _SOLAR_COST_OF_A_MW

_BATTERY_COST: Final = _calculate_annuity(_DISCOUNT_RATE, _COST_YEARS) * (
    _BATTERY_COST_OF_A_MW + TEN_YEAR_BATTERY_HOURS * _BATTERY_COST_OF_A_MWH
)


@dataclass(frozen=True)
class TenYearComponent:
    """One component of the ten-year network, for a caller that adds it in Python and for a
    caller that posts it to the route of its type. A value of ``series`` holds one number for
    each timestep of the whole axis, and travels in the network's series PATCH."""

    component_type: str
    url_token: str
    name: str
    fields: Mapping[str, JsonValue] = field(default_factory=dict)
    series: Mapping[str, tuple[float, ...]] = field(default_factory=dict)


def build_ten_year_timesteps() -> tuple[str, ...]:
    return tuple(
        timestep for year in TEN_YEAR_YEARS for timestep in build_ten_year_timesteps_of(year)
    )


def build_ten_year_timesteps_of(year: int) -> tuple[str, ...]:
    return tuple(f"{year}-01-01T{hour:02d}:00" for hour in TEN_YEAR_HOURS)


def build_ten_year_sun_profile() -> tuple[float, ...]:
    return tuple(
        float(hour == TEN_YEAR_SUN_HOUR) for _ in TEN_YEAR_YEARS for hour in TEN_YEAR_HOURS
    )


def list_ten_year_components() -> tuple[TenYearComponent, ...]:
    """The network of docs/examples/workflow/solve_the_data_centre_one_year_at_a_time.ipynb,
    with the costs of docs/examples/pypsa/example-3. Each year builds solar for its sun hour
    and a battery for its dark hours, and the battery of 2025 retires in 2030, so a run of
    the ten-years workflow over this network builds, carries and retires an asset."""
    return (
        TenYearComponent("Bus", "buses", _BUS),
        TenYearComponent("Load", "loads", _DEMAND, {"bus": _BUS, "p_set": TEN_YEAR_LOAD_MW}),
        TenYearComponent(
            "Generator",
            "generators",
            _GRID,
            {"bus": _BUS, "p_nom": TEN_YEAR_GRID_MW, "marginal_cost": TEN_YEAR_GRID_PRICE},
        ),
        TenYearComponent(
            "Generator",
            "generators",
            TEN_YEAR_SOLAR,
            {"bus": _BUS, "p_nom_extendable": True, "capital_cost": _SOLAR_COST},
            {"p_max_pu": build_ten_year_sun_profile()},
        ),
        TenYearComponent(
            "StorageUnit",
            "storage_units",
            TEN_YEAR_BATTERY,
            {
                "bus": _BUS,
                "p_nom_extendable": True,
                "capital_cost": _BATTERY_COST,
                "max_hours": TEN_YEAR_BATTERY_HOURS,
                "lifetime": TEN_YEAR_BATTERY_LIFETIME,
                "cyclic_state_of_charge": True,
            },
        ),
    )


def save_ten_year_network(*, project: str = RUN_PROJECT, name: str = "ten-years") -> NetworkRef:
    """The caller creates the project, because a scenario may already hold it."""
    network = Network(name=name, framework="pypsa")
    network.project_name = project
    network.timesteps = build_ten_year_timesteps()
    for part in list_ten_year_components():
        curves = {attribute: list(values) for attribute, values in part.series.items()}
        network.add_component(part.component_type, part.name, **part.fields, **curves)
    network.save(title="v1")
    return NetworkRef(project=project, name=name)


def save_proving_network(
    name: str,
    framework: str,
    *,
    gas_mw: float = PROVING_FIRST_GAS_MW,
    generator: str = "gas",
) -> VersionId:
    """The network of the milestone 1 workflow: one bus, a day of hours, a load that peaks
    above the gas generator, so the first solve is infeasible and the loop raises the gas.
    The caller creates the project, because a scenario may already hold it."""
    network = Network(name=name, framework=framework)
    network.project_name = RUN_PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(PROVING_HOURS))
    network.add_component("Bus", "bus")
    peak = PROVING_PEAK_MW - PROVING_BASE_MW
    load_mw = [
        PROVING_BASE_MW + peak * (hour == PROVING_PEAK_HOUR) for hour in range(PROVING_HOURS)
    ]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component(
        "Generator", generator, bus="bus", p_nom=gas_mw, marginal_cost=PROVING_GAS_PRICE
    )
    return network.save(title="v1").version_id


def get_finished_run(run: WorkflowRun, seconds: float = RUN_SECONDS) -> WorkflowRun:
    """Waits for the end of ``run`` from a test with no event loop of its own."""

    async def get_ended_run() -> WorkflowRun:
        return await run

    return asyncio.run(asyncio.wait_for(get_ended_run(), timeout=seconds))


def list_step_keys_and_statuses(run: WorkflowRun) -> list[tuple[str, StepStatus]]:
    return [(record.step_key, record.status) for record in run.list_step_statuses()]


def build_raise_gas_workflow(name: str = "raise-gas") -> Workflow:
    """The workflow of milestone 1, with its calls in the form of the design's sample."""
    body = (
        LoopBody()
        .add_step("solve", solve, on_infeasible=OnInfeasible.CONTINUE)
        .set_finished_when(Output("solve").is_feasible, value=Output("solve").network)
        .add_step(
            "raise", update_component, LoopInput(), "Generator", "gas", p_nom=Add(Var("step_mw"))
        )
    )
    return (
        Workflow(name)
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_loop_until("raise-loop", max_passes=Var("max_passes"), body=body)
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def build_cut_gas_workflow() -> Workflow:
    """The constraint and calculate steps and the loop test of the design of milestone 1c, in
    the form of its sample."""
    wind_change = abs(Output("wind-mw") - Previous(Output("wind-mw"))) / Previous(Output("wind-mw"))
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
        .set_finished_when(wind_change < Var("tolerance"), value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(Var("cut")))
    )
    return (
        Workflow("cut-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("cut", float, default=0.5)
        .add_variable("tolerance", float, default=0.01)
        .add_variable("max_passes", int, default=10)
        .add_step("load", load, Var("base"))
        .add_step(
            "add-cap",
            add_constraint,
            name="gas-cap",
            expression='sum(Generator[carrier="gas"].p) <= 1800',
        )
        .add_loop_until("cut-loop", max_passes=Var("max_passes"), body=body)
        .add_step("gas-share", calculate, Output("cut-loop"), expression=GAS_SHARE)
        .add_step("uncap", remove_constraint, Output("cut-loop"), name="gas-cap")
        .add_step("save-uncapped", save, as_new_version_of=Var("base"))
    )


def build_fixed_passes_workflow() -> Workflow:
    """The design's sample of a loop of a fixed number of passes."""
    body = (
        LoopBody()
        .add_step("solve", solve)
        .set_finished_when(PassNumber() >= Var("passes"), value=Output("solve").network)
        .add_step("next", update_constraint, LoopInput(), name="gas-cap", bound=Add(-100.0))
    )
    return (
        Workflow("fixed-passes")
        .add_network_variable("base", framework="pypsa")
        .add_variable("passes", int, default=3)
        .add_step("load", load, Var("base"))
        .add_loop_until("fixed-loop", body=body, max_passes=10)
    )


def build_three_valued_workflow() -> Workflow:
    """A loop test that reads the pass before inside Not, All and Any, a field of a step's
    output in the pass before, and the pass number."""
    wind = Output("wind-mw")
    change = (wind - Previous(wind)) / (Previous(wind) - 1.0)
    is_feasible = Output("solve").is_feasible
    test = Any(
        All(Not(change > Var("tolerance")), NotEqual(Previous(is_feasible), is_feasible)),
        PassNumber() >= Var("passes"),
    )
    body = (
        LoopBody()
        .add_step("solve", solve)
        .add_step("wind-mw", calculate, Output("solve").network, expression=WIND_MW)
        .set_finished_when(test, value=Output("solve").network)
        .add_step("lower", update_constraint, LoopInput(), name="gas-cap", bound=Scale(0.5))
    )
    return (
        Workflow("three-valued")
        .add_network_variable("base", framework="pypsa")
        .add_variable("tolerance", float, default=0.01)
        .add_variable("passes", int, default=3)
        .add_step("load", load, Var("base"))
        .add_loop_until("cut-loop", body=body, max_passes=10)
    )


def build_ten_years_workflow() -> Workflow:
    """The proving workflow of docs/specs/2026-11-11-workflow-loop-over-a-list-design.md."""
    cut = LoopBody().add_step("cut-year", slice_year, LoopInput(), year=LoopItem())
    return _build_ten_years(_add_the_steps_after_the_cut(cut, Output("cut-year")))


def build_raised_2032_workflow() -> Workflow:
    """The design's hand edit of the proving workflow: a condition after the cut raises the
    load of the 2032 solve alone by 20%."""
    raise_2032 = Branch().add_step(
        "raise-2032", update_component, Output("cut-year"), "Load", "demand", p_set=Scale(1.2)
    )
    cut = (
        LoopBody()
        .add_step("cut-year", slice_year, LoopInput(), year=LoopItem())
        .add_condition("if-2032", Equal(LoopItem(), 2032), then=raise_2032, otherwise=Branch())
    )
    return _build_ten_years(_add_the_steps_after_the_cut(cut, Output("if-2032")))


def _build_ten_years(body: LoopBody) -> Workflow:
    return (
        Workflow(TEN_YEARS_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_variable("load_growth", float, default=1.05)
        .add_step("load", load, Var("base"))
        .add_step("years-of-base", list_years, Output("load"))
        .add_for_each("years", start=Output("load"), items=Output("years-of-base"), body=body)
    )


def _add_the_steps_after_the_cut(body: LoopBody, solved: Output) -> LoopBody:
    return (
        body.add_step("solve", solve, solved)
        .add_step("carry", add_built_assets, LoopInput(), Output("solve").network, year=LoopItem())
        .add_step(
            "grow-load",
            update_component,
            Output("carry"),
            "Load",
            "demand",
            p_set=Scale(Var("load_growth")),
        )
    )


def write_run_code(object_store: ObjectStore, text: str) -> str:
    """Stores ``text`` where a run stores its generated code, and answers its code hash."""
    code_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
    with object_store.open_for_write(ObjectKey(f"workflow-code/{code_hash}.py")) as stream:
        stream.write(text.encode("utf-8"))
    return code_hash
