from __future__ import annotations

from pathlib import Path
from typing import Final

import tz_ps_pypsa
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import Var, Workflow, WorkflowRun, list_saved_versions
from tz_ps_workflow.steps import load, solve

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_SAVED: Final = "data-centre-160"

_HOURS: Final = 24

_SWEEP: Final = "grid-price-sweep"


def _save_one_bus() -> NetworkRef:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=200.0, marginal_cost=50.0)
    network.save(title="v1")
    return NetworkRef(project="Demo", name="one-bus")


def _run_solve(name: str = _SWEEP) -> WorkflowRun:
    workflow = (
        Workflow(name)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
    )
    return get_finished_run(
        workflow.run(project=RUN_PROJECT, base=NetworkRef(project="Demo", name="one-bus")),
        seconds=TIMEOUT_SECONDS,
    )


def test_each_save_of_a_run_of_the_workflow_is_in_the_list(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve()
    saved = run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))

    listed = list_saved_versions(RUN_PROJECT, _SWEEP)

    assert [(record.workflow_run_id, record.step_key, record.network) for record in listed] == [
        (run.run_id, "solve", saved)
    ]


def test_a_save_of_a_run_of_another_workflow_is_not_in_the_list(tmp_path: Path) -> None:
    _save_one_bus()
    _run_solve("another-sweep").save_step_output(
        "solve", as_new_network=NetworkRef(project="Demo", name=_SAVED)
    )

    assert list_saved_versions(RUN_PROJECT, _SWEEP) == []


def test_a_renamed_network_stays_in_the_list_under_its_new_name(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename_network(_SAVED, "data-centre-180")

    (listed,) = list_saved_versions(RUN_PROJECT, _SWEEP)

    assert listed.network.name == "data-centre-180"


def test_a_renamed_project_keeps_its_runs_saves_under_its_new_name(tmp_path: Path) -> None:
    """The row holds the project the run named, so the list must answer the saves of a
    project that was renamed since, under the name it has now."""
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename("Demo 2")

    (listed,) = list_saved_versions("Demo 2", _SWEEP)

    assert listed.network.project == "Demo 2"


def test_a_new_project_that_takes_a_freed_name_gets_none_of_its_saves(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename("Demo 2")
    Project.create("Demo")

    assert list_saved_versions("Demo", _SWEEP) == []


def test_a_network_name_freed_by_a_rename_and_saved_again_reads_as_two_networks(
    tmp_path: Path,
) -> None:
    """Each save reads its name as of its own time, so the first save follows the rename and
    the second keeps the name the rename freed."""
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename_network(_SAVED, "data-centre-180")
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))

    listed = list_saved_versions(RUN_PROJECT, _SWEEP)

    assert [record.network.name for record in listed] == ["data-centre-180", _SAVED]


def test_two_renames_of_one_network_read_as_the_name_it_has_now(tmp_path: Path) -> None:
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename_network(_SAVED, "data-centre-180")
    Project.get("Demo").rename_network("data-centre-180", "data-centre-200")

    (listed,) = list_saved_versions(RUN_PROJECT, _SWEEP)

    assert listed.network.name == "data-centre-200"


def test_a_rename_of_the_project_and_of_the_network_both_reach_the_list(
    tmp_path: Path,
) -> None:
    _save_one_bus()
    run = _run_solve()
    run.save_step_output("solve", as_new_network=NetworkRef(project="Demo", name=_SAVED))
    Project.get("Demo").rename_network(_SAVED, "data-centre-180")
    Project.get("Demo").rename("Demo 2")

    (listed,) = list_saved_versions("Demo 2", _SWEEP)

    assert (listed.network.project, listed.network.name) == ("Demo 2", "data-centre-180")
