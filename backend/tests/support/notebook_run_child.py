"""Child process for the HTTP scenarios of workflow runs: a notebook on the storage root of the
parent, which saves a network, runs a workflow of one load step in a project to its end, and
writes the run id to a file.

Run: python notebook_run_child.py <project> <workflow name> <run id file> <seconds>
"""

from __future__ import annotations

import sys
from pathlib import Path

import tz_ps_pypsa
from tz_ps_models import NetworkRef
from tz_ps_testing.workflow_runs import get_finished_run
from tz_ps_workflow import Var, Workflow
from tz_ps_workflow.steps import load

from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_NETWORK = "base"


def save_base(project: str) -> NetworkRef:
    Project.create(project)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = project
    network.add_component("Bus", "bus")
    network.save(title="v1")
    return NetworkRef(project=project, name=_NETWORK)


def main(project: str, workflow_name: str, run_id_file: Path, seconds: float) -> None:
    base = save_base(project)
    workflow = (
        Workflow(workflow_name)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
    )
    run = get_finished_run(workflow.run(project=project, base=base), seconds=seconds)
    run_id_file.write_text(run.run_id, encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], Path(sys.argv[3]), float(sys.argv[4]))
