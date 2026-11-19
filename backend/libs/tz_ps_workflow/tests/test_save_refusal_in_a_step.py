"""No step of a library may write a network version, so a run leaves its input as it was.

#478 finding 8 saw a study start from the output of its own earlier run.
"""

from __future__ import annotations

import importlib
import types
from collections.abc import Callable

import pytest
from tz_ps_models import NetworkRef, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import Var, Workflow, WorkflowRun
from tz_ps_workflow.steps import load, save

from tz_ps_conductor import Network, NetworkSaveRefusedError, Project

_SAVING_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="saving.save_it", version=1)
def save_it(net: Network) -> Network:
    net.save(title="a step wrote this")
    return net


@step(name="saving.save_through_the_project", version=1)
def save_through_the_project(net: Network) -> Network:
    net.project.save_network(net, title="a step wrote this")
    return net
"""


@pytest.fixture
def saving(install_step_package: Callable[..., None]) -> types.ModuleType:
    install_step_package(
        "saving-steps", {"saving_steps.steps": _SAVING_STEPS}, {"saving": "saving_steps.steps"}
    )
    return importlib.import_module("saving_steps.steps")


@pytest.fixture
def base(run_project: Project) -> Network:
    net = Network(name="one-bus", framework="pypsa")
    net.project_name = RUN_PROJECT
    net.set_timesteps(["t0", "t1"]).add_component("Bus", "bus")
    net.save(title="v1")
    return Project.get(RUN_PROJECT).get_network("one-bus")


def _run_one_step(step_id: str, function: Callable[..., object], base: Network) -> WorkflowRun:
    workflow = (
        Workflow("saving")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step(step_id, function)
    )
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=base))


def _read_version_number(name: str = "one-bus") -> int:
    return Project.get(RUN_PROJECT).get_network_record(name).version.version_number


@pytest.mark.parametrize(
    ("step_id", "function_name"),
    [("save-it", "save_it"), ("save-through-the-project", "save_through_the_project")],
)
def test_a_step_that_saves_its_network_fails_the_run(
    saving: types.ModuleType, base: Network, step_id: str, function_name: str
) -> None:
    run = _run_one_step(step_id, getattr(saving, function_name), base)

    assert run.get_status().status is WorkflowRunStatus.FAILED
    (failed,) = [record for record in run.list_step_statuses() if record.step_key == step_id]
    assert failed.error_type == NetworkSaveRefusedError.__name__
    assert "only the save step writes a version" in str(failed.error_message)


def test_the_base_keeps_its_current_version_when_a_step_tries_to_save(
    saving: types.ModuleType, base: Network
) -> None:
    before = _read_version_number()

    _run_one_step("save-it", saving.save_it, base)

    assert _read_version_number() == before


def test_the_built_in_save_step_still_writes_its_version(base: Network) -> None:
    before = _read_version_number()
    workflow = (
        Workflow("saving-allowed")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )

    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=base))

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _read_version_number() == before + 1


def test_a_run_loads_the_version_its_reference_names(base: Network) -> None:
    """A notebook may name any version, and the run reads that one, not the current one."""
    first = base.version
    assert first is not None
    base.add_component("Bus", "second")
    base.save(title="v2")
    workflow = (
        Workflow("loading")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )

    run = get_finished_run(
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project=RUN_PROJECT, name="one-bus", version_id=first),
        )
    )

    # Only a solve keeps its network once a run ends, so the version the run read shows in
    # the step's preview, not in a network loaded back from its handover.
    buses = next(table for table in run.get_step_preview("load").tables if table.name == "Bus")
    assert [row[0] for row in buses.rows] == ["bus"]
