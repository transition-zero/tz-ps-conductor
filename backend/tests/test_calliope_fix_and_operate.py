"""Calliope's fix_optimal_capacities, as a method of its own and as a tick on plan, and
operate, through the real solver."""

from __future__ import annotations

import json
from typing import Any

import numpy as np
import pytest
import tz_ps_calliope
from tz_ps_calliope.methods import FIXED_CAPACITIES, NO_CYCLIC_STORAGE
from tz_ps_datawarehouse import WarehouseKind
from tz_ps_models import (
    RESULTS_RUN_ID,
    ComponentKey,
    MethodNotApplicableError,
    NetworkStatus,
    Outcome,
    Run,
)
from tz_ps_runner import JobStatus, SolveRun
from tz_ps_testing.paths import BACKEND

from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

FIX_CAPACITIES = "fix_optimal_capacities"

OPERATE = "operate"

_TIMESTEPS = [f"2005-01-0{day} {hour:02d}:00" for day in (1, 2) for hour in range(24)]

_ROLLING = {"window": "12h", "horizon": "24h"}

_FIXTURES = BACKEND / "tests" / "fixtures" / "calliope"


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED, WarehouseKind.POSTGRESQL],
    ids=lambda kind: kind.value,
)
def warehouse_kind(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> WarehouseKind:
    kind: WarehouseKind = request.param
    storage: dict[str, object] = {"warehouse_kind": kind.value}
    if kind is WarehouseKind.POSTGRESQL:
        storage["warehouse_settings"] = {"url": request.getfixturevalue("postgresql_url")}
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": storage}))
    clear_dependencies()
    return kind


def _bounded(family: str, value: float) -> dict[str, float]:
    return {f"{family}_min": value, f"{family}_max": value}


def _build_network(
    *,
    ccgt: dict[str, Any] | None = None,
    ac: dict[str, Any] | None = None,
    demand_bounds: dict[str, Any] | None = None,
    demand: list[float] | None = None,
    extra: tuple[dict[str, Any], ...] = (),
) -> Network:
    """The notebook's two regions: gas at region1 serves demand at region2 over one line."""
    network = Network(name="baseline", framework=tz_ps_calliope.FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS
    components: tuple[dict[str, Any], ...] = (
        {"component_type": "Global", "name": "global", "objective": "min_cost_optimisation"},
        {"component_type": "Node", "name": "region1", "latitude": 40.0, "longitude": -2.0},
        {"component_type": "Node", "name": "region2", "latitude": 40.0, "longitude": 1.0},
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "carrier_out[carriers=power]": True,
            "flow_out_eff": 0.5,
            "lifetime": 25.0,
            "cost_flow_cap[costs=monetary]": 750.0,
            "cost_flow_out[costs=monetary]": 0.02,
            "cost_interest_rate[costs=monetary]": 0.1,
        },
        {
            "component_type": "Tech",
            "name": "demand_power",
            "base_tech": "demand",
            "carrier_in[carriers=power]": True,
        },
        {
            "component_type": "Tech",
            "name": "ac",
            "base_tech": "transmission",
            "carrier_in[carriers=power]": True,
            "carrier_out[carriers=power]": True,
            "link_from": "region1",
            "link_to": "region2",
            **(ac or {"flow_cap_max": 10000.0}),
        },
        {
            "component_type": "TechNode",
            "name": "ccgt@region1",
            "tech": "ccgt",
            "node": "region1",
            **(ccgt or {"flow_cap_max": 30000.0}),
        },
        {
            "component_type": "TechNode",
            "name": "demand_power@region2",
            "tech": "demand_power",
            "node": "region2",
            "sink_use_equals": demand or [1000.0] * len(_TIMESTEPS),
            **(demand_bounds or {}),
        },
        *extra,
    )
    for component in components:
        body = dict(component)
        network.add_component(body.pop("component_type"), body.pop("name"), **body)
    return network


def _build_fixed_network(
    *, ccgt_capacity: float = 3000.0, extra: tuple[dict[str, Any], ...] = ()
) -> Network:
    """Every capacity bounded above and below at one value, as operate needs."""
    return _build_network(
        ccgt={**_bounded("flow_cap", ccgt_capacity), **_bounded("source_cap", 1e5)},
        ac=_bounded("flow_cap", 3000.0),
        demand_bounds=_bounded("flow_cap", 3000.0),
        extra=extra,
    )


def _save(network: Network) -> Network:
    Project.create("acme").save_network(network, title="v1")
    return network


def _settle(job: SolveRun) -> Outcome:
    wait_until(lambda: job.find_outcome() is not None)
    outcome = job.find_outcome()
    assert outcome is not None
    return outcome


def _succeed(job: SolveRun) -> Run:
    outcome = _settle(job)
    assert outcome.status is JobStatus.SUCCEEDED, outcome
    return job.runner.get_run(job.run_id)


def _written_by(run: Run) -> Network:
    assert run.output_version_id is not None
    return Project.get("acme").get_network("baseline", version_id=run.output_version_id)


def _solved_from(network: Network) -> Network:
    """The version the plan read, where versions are kept; the one stored version, which
    the plan overwrote, where they are not."""
    project = Project.get("acme")
    return network if project.keeps_history else project.get_network("baseline")


def _read_title(run: Run) -> str:
    assert run.output_version_id is not None
    record = Project.get("acme").get_network_record("baseline", version_id=run.output_version_id)
    return record.version.title


def _read(network: Network, component_type: str, name: str, attribute: str) -> Any:
    component = network.model.find_component(ComponentKey(name=name, component_type=component_type))
    assert component is not None
    return component.find_value(attribute)


@pytest.mark.usefixtures("warehouse_kind")
def test_fixing_capacities_bounds_each_capacity_at_the_optimum_the_plan_found() -> None:
    # Arrange
    network = _save(_build_network())
    _succeed(network.solve())
    solved = network.get_results()

    # Act
    written = _written_by(_succeed(_solved_from(network).solve(method=FIX_CAPACITIES)))

    # Assert
    ccgt = _read(solved, "TechNode", "ccgt@region1", "flow_cap[carriers=power]")
    ac = _read(solved, "Tech", "ac", "flow_cap[carriers=power,nodes=region1]")
    source = _read(solved, "TechNode", "ccgt@region1", "source_cap")
    assert min(ccgt, ac, source) > 0
    for bound in ("min", "max"):
        assert _read(written, "TechNode", "ccgt@region1", f"flow_cap_{bound}") == ccgt
        assert _read(written, "Tech", "ac", f"flow_cap_{bound}") == ac
        assert _read(written, "TechNode", "ccgt@region1", f"source_cap_{bound}") == source


def test_the_version_a_fix_writes_holds_no_results_and_can_be_operated() -> None:
    # Arrange
    network = _save(_build_network())
    _succeed(network.solve())

    # Act
    run = _succeed(network.solve(method=FIX_CAPACITIES))

    # Assert
    written = _written_by(run)
    assert written.model.status is NetworkStatus.NOT_RUN
    assert RESULTS_RUN_ID not in written.model.metadata
    assert not written.has_results()
    assert _read(written, "TechNode", "ccgt@region1", "flow_cap[carriers=power]") is None
    assert (run.objective, run.solve_seconds) == (None, None)
    available = {method.method: method for method in written.list_method_availability()}
    assert available[OPERATE].is_available, available[OPERATE]


def test_fixing_capacities_names_each_bound_in_the_dimensions_its_tech_already_names() -> None:
    # Arrange
    network = Network.load_network_file("calliope", _FIXTURES / "urban_scale.nc")
    network.name = "baseline"
    _save(network)
    _succeed(network.solve())
    solved = network.get_results()

    # Act
    written = _written_by(_succeed(network.solve(method=FIX_CAPACITIES)))

    # Assert
    for carrier in ("electricity", "gas", "heat"):
        optimum = _read(solved, "TechNode", "chp@X1", f"flow_cap[carriers={carrier}]")
        for bound in ("min", "max"):
            spelt = f"flow_cap_{bound}[carriers={carrier}]"
            assert _read(written, "TechNode", "chp@X1", spelt) == optimum
    assert _read(written, "TechNode", "pv@X2", "area_use_max") == _read(
        solved, "TechNode", "pv@X2", "area_use"
    )
    written.validate()


def test_operate_is_refused_while_a_capacity_is_free() -> None:
    # Arrange
    network = _save(_build_network())

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method=OPERATE, params=_ROLLING)

    # Assert
    assert (refused.value.method, refused.value.reason) == (
        OPERATE,
        FIXED_CAPACITIES,
    )
    assert "Plan with Fix optimal capacities ticked" in refused.value.reason.unmet_detail


def test_operate_is_refused_while_storage_is_cyclic() -> None:
    # Arrange
    battery = (
        {
            "component_type": "Tech",
            "name": "battery",
            "base_tech": "storage",
            "carrier_in[carriers=power]": True,
            "carrier_out[carriers=power]": True,
        },
        {
            "component_type": "TechNode",
            "name": "battery@region2",
            "tech": "battery",
            "node": "region2",
            **_bounded("flow_cap", 100.0),
            **_bounded("storage_cap", 400.0),
        },
    )
    network = _save(_build_fixed_network(extra=battery))

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method=OPERATE, params=_ROLLING)

    # Assert
    assert refused.value.reason == NO_CYCLIC_STORAGE


def test_operate_after_a_fix_succeeds_with_the_operating_cost_as_its_objective() -> None:
    # Arrange
    network = _save(_build_network())
    planned = _succeed(network.solve())
    fixed = _written_by(_succeed(network.solve(method=FIX_CAPACITIES)))

    # Act
    run = _succeed(fixed.solve(method=OPERATE, params=_ROLLING))

    # Assert
    operated = _written_by(run)
    flow_out = _read(operated, "TechNode", "ccgt@region1", "flow_out[carriers=power]")
    assert run.objective == pytest.approx(0.02 * float(np.sum(flow_out)))
    assert isinstance(run.objective, float)
    assert isinstance(planned.objective, float)
    assert run.objective < planned.objective


def test_operate_holds_each_technology_to_its_fixed_capacity() -> None:
    # Arrange
    peaker = (
        {
            "component_type": "Tech",
            "name": "peaker",
            "base_tech": "supply",
            "carrier_out[carriers=power]": True,
            "cost_flow_out[costs=monetary]": 0.1,
        },
        {
            "component_type": "TechNode",
            "name": "peaker@region1",
            "tech": "peaker",
            "node": "region1",
            **_bounded("flow_cap", 3000.0),
            **_bounded("source_cap", 1e5),
        },
    )
    network = _save(_build_fixed_network(ccgt_capacity=300.0, extra=peaker))

    # Act
    run = _succeed(network.solve(method=OPERATE, params=_ROLLING))

    # Assert
    assert run.objective == pytest.approx(len(_TIMESTEPS) * (300.0 * 0.02 + 700.0 * 0.1))


def test_an_example_with_conversion_and_transmission_operates_once_its_capacities_are_fixed() -> (
    None
):
    # Arrange
    network = Network.load_network_file("calliope", _FIXTURES / "urban_scale.nc")
    network.name = "baseline"
    _save(network)
    _succeed(network.solve())
    fixed = _written_by(_succeed(network.solve(method=FIX_CAPACITIES)))

    # Act
    run = _succeed(fixed.solve(method=OPERATE))

    # Assert
    assert isinstance(run.objective, float)
    assert run.objective > 0


@pytest.mark.usefixtures("warehouse_kind")
def test_a_ticked_plan_bounds_each_capacity_at_its_optimum_beside_the_results() -> None:
    # Arrange
    network = _save(_build_network())

    # Act
    run = _succeed(network.solve(params={FIX_CAPACITIES: True}))

    # Assert
    written = _written_by(run)
    ccgt = _read(written, "TechNode", "ccgt@region1", "flow_cap[carriers=power]")
    ac = _read(written, "Tech", "ac", "flow_cap[carriers=power,nodes=region1]")
    assert 0 < ccgt < 30000.0
    for bound in ("min", "max"):
        assert _read(written, "TechNode", "ccgt@region1", f"flow_cap_{bound}") == ccgt
        assert _read(written, "Tech", "ac", f"flow_cap_{bound}") == ac
    assert written.has_results()
    assert written.model.metadata[RESULTS_RUN_ID] == run.run_id


def test_a_ticked_plan_s_version_is_titled_with_the_fix_it_applied() -> None:
    # Arrange
    network = _save(_build_network())

    # Act
    run = _succeed(network.solve(params={FIX_CAPACITIES: True}))

    # Assert
    assert _read_title(run) == "Plan run of v1, capacities fixed"


def test_operate_runs_on_the_version_a_ticked_plan_wrote() -> None:
    # Arrange
    network = _save(_build_network())
    planned = _written_by(_succeed(network.solve(params={FIX_CAPACITIES: True})))

    # Act
    run = _succeed(planned.solve(method=OPERATE, params=_ROLLING))

    # Assert
    assert isinstance(run.objective, float)
    assert run.objective > 0


def test_a_ticked_plan_on_capacities_already_fixed_reads_as_not_fixed() -> None:
    # Arrange
    network = _save(_build_fixed_network())

    # Act
    run = _succeed(network.solve(params={FIX_CAPACITIES: True}))

    # Assert
    assert _read_title(run) == "Plan run of v1"
    assert _read(_written_by(run), "TechNode", "ccgt@region1", "flow_cap_min") == 3000.0


def _build_unnamed_bound_network() -> Network:
    """Biogas sorts before the turbine, so its bounds are worked out before the turbine's
    ``flow_cap_max``, which names no carrier while the turbine's gas and heat capacities
    differ, is refused."""
    network = Network(name="baseline", framework=tz_ps_calliope.FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS[:2]
    invested = {
        "lifetime": 25.0,
        "cost_flow_cap[costs=monetary]": 1.0,
        "cost_interest_rate[costs=monetary]": 0.1,
    }
    components: tuple[dict[str, Any], ...] = (
        {"component_type": "Global", "name": "global"},
        {"component_type": "Node", "name": "region1"},
        {
            "component_type": "Tech",
            "name": "biogas",
            "base_tech": "supply",
            "carrier_out[carriers=gas]": True,
            **invested,
        },
        {
            "component_type": "Tech",
            "name": "demand_heat",
            "base_tech": "demand",
            "carrier_in[carriers=heat]": True,
        },
        {
            "component_type": "Tech",
            "name": "turbine",
            "base_tech": "conversion",
            "carrier_in[carriers=gas]": True,
            "carrier_out[carriers=heat]": True,
            "flow_out_eff": 0.5,
            "flow_cap_max": 500.0,
            **invested,
        },
        {
            "component_type": "TechNode",
            "name": "biogas@region1",
            "tech": "biogas",
            "node": "region1",
        },
        {
            "component_type": "TechNode",
            "name": "demand_heat@region1",
            "tech": "demand_heat",
            "node": "region1",
            "sink_use_equals": [10.0, 20.0],
        },
        {
            "component_type": "TechNode",
            "name": "turbine@region1",
            "tech": "turbine",
            "node": "region1",
        },
    )
    for component in components:
        body = dict(component)
        network.add_component(body.pop("component_type"), body.pop("name"), **body)
    return network


def test_a_ticked_plan_that_cannot_name_a_bound_keeps_its_results_fixes_none_and_warns() -> None:
    # Arrange
    network = _save(_build_unnamed_bound_network())

    # Act
    run = _succeed(network.solve(params={FIX_CAPACITIES: True}))

    # Assert
    written = _written_by(run)
    assert written.has_results()
    assert _read(written, "TechNode", "biogas@region1", "flow_cap[carriers=gas]") > 0
    assert _read(written, "TechNode", "biogas@region1", "flow_cap_min") is None
    assert _read_title(run) == "Plan run of v1"
    (warning,) = run.warnings
    assert warning.type == "capacities-not-fixed"
    assert "'turbine'" in warning.detail


def _build_node_bound_network(**node: float) -> Network:
    """Each Node holds flow_cap_max and ``node``, and every capacity costs, so the plan
    builds the gas plant, the line and the demand each at the demand's 1000."""
    network = Network(name="baseline", framework=tz_ps_calliope.FRAMEWORK_NAME)
    network.timesteps = _TIMESTEPS[:4]
    invested = {
        "lifetime": 25.0,
        "cost_flow_cap[costs=monetary]": 1.0,
        "cost_interest_rate[costs=monetary]": 0.1,
    }
    components: tuple[dict[str, Any], ...] = (
        {"component_type": "Global", "name": "global"},
        {"component_type": "Node", "name": "region1", "flow_cap_max": 5000.0, **node},
        {"component_type": "Node", "name": "region2", "flow_cap_max": 5000.0, **node},
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "carrier_out[carriers=power]": True,
            "cost_flow_out[costs=monetary]": 0.02,
            **invested,
        },
        {
            "component_type": "Tech",
            "name": "demand_power",
            "base_tech": "demand",
            "carrier_in[carriers=power]": True,
            **invested,
        },
        {
            "component_type": "Tech",
            "name": "ac",
            "base_tech": "transmission",
            "carrier_in[carriers=power]": True,
            "carrier_out[carriers=power]": True,
            "link_from": "region1",
            "link_to": "region2",
            **invested,
        },
        {"component_type": "TechNode", "name": "ccgt@region1", "tech": "ccgt", "node": "region1"},
        {
            "component_type": "TechNode",
            "name": "demand_power@region2",
            "tech": "demand_power",
            "node": "region2",
            "sink_use_equals": [1000.0] * 4,
        },
    )
    for component in components:
        body = dict(component)
        network.add_component(body.pop("component_type"), body.pop("name"), **body)
    return network


@pytest.mark.usefixtures("warehouse_kind")
def test_a_ticked_plan_fixes_a_bound_its_nodes_hold_on_the_nodes_and_operate_runs() -> None:
    # Arrange
    network = _save(_build_node_bound_network())

    # Act
    planned = _written_by(_succeed(network.solve(params={FIX_CAPACITIES: True})))

    # Assert
    for node in ("region1", "region2"):
        assert _read(planned, "Node", node, "flow_cap_max") == pytest.approx(1000.0)
    assert _read(planned, "TechNode", "ccgt@region1", "flow_cap_max") is None
    run = _succeed(planned.solve(method=OPERATE, params={"window": "2h", "horizon": "2h"}))
    assert isinstance(run.objective, float)


def test_operate_runs_once_a_ticked_plan_fixes_an_area_its_line_s_end_nodes_bound() -> None:
    # Arrange
    network = _save(_build_node_bound_network(area_use_max=50.0))
    planned = _written_by(_succeed(network.solve(params={FIX_CAPACITIES: True})))

    # Act
    run = _succeed(planned.solve(method=OPERATE, params={"window": "2h", "horizon": "2h"}))

    # Assert
    assert _read(planned, "Tech", "ac", "area_use[nodes=region1]") is not None
    assert isinstance(run.objective, float)


@pytest.mark.usefixtures("warehouse_kind")
def test_a_ticked_plan_on_a_results_version_fixes_its_own_optima_and_operate_runs() -> None:
    # Arrange
    network = _save(_build_network())
    solved = _written_by(_succeed(network.solve()))

    # Act
    run = _succeed(solved.solve(params={FIX_CAPACITIES: True}))

    # Assert
    written = _written_by(run)
    ccgt = _read(written, "TechNode", "ccgt@region1", "flow_cap[carriers=power]")
    ac = _read(written, "Tech", "ac", "flow_cap[carriers=power,nodes=region1]")
    for bound in ("min", "max"):
        assert _read(written, "TechNode", "ccgt@region1", f"flow_cap_{bound}") == ccgt
        assert _read(written, "Tech", "ac", f"flow_cap_{bound}") == ac
    operated = _succeed(written.solve(method=OPERATE, params=_ROLLING))
    assert isinstance(operated.objective, float)


def test_operate_runs_once_a_ticked_plan_fixes_a_network_whose_nodes_bound_no_area() -> None:
    # Arrange
    network = _save(_build_node_bound_network(area_use_max=float("inf")))
    planned = _written_by(_succeed(network.solve(params={FIX_CAPACITIES: True})))

    # Act
    run = _succeed(planned.solve(method=OPERATE, params={"window": "2h", "horizon": "2h"}))

    # Assert
    assert _read(planned, "TechNode", "ccgt@region1", "area_use") is None
    assert isinstance(run.objective, float)


@pytest.mark.usefixtures("warehouse_kind")
def test_the_fix_method_on_capacities_already_fixed_succeeds_and_changes_no_bound() -> None:
    # Arrange
    network = _save(_build_fixed_network())
    _succeed(network.solve())
    bounds = (
        ("TechNode", "ccgt@region1", "flow_cap"),
        ("TechNode", "ccgt@region1", "source_cap"),
        ("TechNode", "demand_power@region2", "flow_cap"),
        ("Tech", "ac", "flow_cap"),
    )
    held = {
        (component_type, name, f"{family}_{bound}"): _read(
            network, component_type, name, f"{family}_{bound}"
        )
        for component_type, name, family in bounds
        for bound in ("min", "max")
    }

    # Act
    run = _succeed(_solved_from(network).solve(method=FIX_CAPACITIES))

    # Assert
    written = _written_by(run)
    assert {key: _read(written, *key) for key in held} == held
