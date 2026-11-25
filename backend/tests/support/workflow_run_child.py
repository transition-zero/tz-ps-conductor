"""Child process that runs real workflow runs against the storage the API already holds.

Run: python workflow_run_child.py <config.json> <result.json> <run count>

The scenarios of ``run_history.feature`` otherwise write run records as the starting
process writes them. This process runs the workflow itself, through the same public API a
notebook uses, so the sweep in the API process meets a history that no test wrote by hand.
It takes no root lock, as a notebook does not, and it writes the run ids it made to the
result file.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import tz_ps_pypsa
from tz_ps_datawarehouse.errors import ProjectNotFoundError

from tz_ps_conductor.dependencies import ENV_VAR
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_PROJECT = "Demo"
_NETWORK = "one-bus"
_WORKFLOW = "raise-gas"
_HOURS = 24


def build_the_network(project: Project) -> None:
    if project.has_network(_NETWORK):
        return
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=200.0, marginal_cost=50.0)
    network.save(title="v1")


def _get_or_create_project() -> Project:
    try:
        return Project.get(_PROJECT)
    except ProjectNotFoundError:
        return Project.create(_PROJECT)


def run_once() -> str:
    from tz_ps_models import NetworkRef
    from tz_ps_testing.workflow_runs import get_finished_run
    from tz_ps_workflow import Output, Var, Workflow
    from tz_ps_workflow.steps import load, save

    workflow = (
        Workflow(_WORKFLOW)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("store", save, Output("load"), as_new_version_of=Var("base"))
    )
    run = get_finished_run(
        workflow.run(project=_PROJECT, base=NetworkRef(project=_PROJECT, name=_NETWORK))
    )
    return run.run_id


def main() -> int:
    config_path, result_path, count = Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3])
    os.environ[ENV_VAR] = config_path.read_text(encoding="utf-8")
    build_the_network(_get_or_create_project())
    run_ids = [run_once() for _ in range(count)]
    result_path.write_text(json.dumps({"run_ids": run_ids}), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
