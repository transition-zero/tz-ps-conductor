"""The value of a ``NetworkRef`` variable, as a run takes it from a notebook."""

from __future__ import annotations

import asyncio

import pytest
from tz_ps_models import NetworkRef, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_steps import load
from tz_ps_workflow import UnsavedNetworkError, Var, Workflow, WorkflowRun

from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

pytestmark = pytest.mark.usefixtures("acme_framework")

_RUN_SECONDS = 30.0


def _wait(run: WorkflowRun) -> WorkflowRun:
    async def wait() -> WorkflowRun:
        return await run

    return asyncio.run(asyncio.wait_for(wait(), timeout=_RUN_SECONDS))


def _build_workflow() -> Workflow:
    return Workflow("pinned").add_variable("base", NetworkRef).add_step("load", load, Var("base"))


def _save_two_versions() -> Project:
    project = Project.create("acme")
    network = Network(name="baseline", framework="acme-fw")
    network.project_name = "acme"
    network.save(title="v1")
    network.description = "2030 pathways"
    network.save(title="v2")
    return project


def test_a_run_pins_a_network_ref_with_no_version_to_the_current_version() -> None:
    # Arrange
    project = _save_two_versions()
    current = project.get_network_record("baseline").version.version_id

    # Act
    run = _build_workflow().run(base=NetworkRef(project="acme", name="baseline"))

    # Assert
    assert run.values["base"] == NetworkRef(project="acme", name="baseline", version_id=current)
    assert _wait(run).get_status() is WorkflowRunStatus.SUCCEEDED


def test_a_run_keeps_a_network_ref_that_names_its_version() -> None:
    project = _save_two_versions()
    first = project.list_versions("baseline")[0].version_id
    pinned = NetworkRef(project="acme", name="baseline", version_id=first)

    run = _build_workflow().run(base=pinned)

    assert run.values["base"] == pinned
    _wait(run)


def test_a_run_takes_a_saved_network_as_the_version_it_holds() -> None:
    # Arrange
    project = _save_two_versions()
    first = project.list_versions("baseline")[0].version_id
    held = project.get_network("baseline", version_id=first)

    # Act
    run = _build_workflow().run(base=held)

    # Assert
    assert run.values["base"] == NetworkRef(project="acme", name="baseline", version_id=first)
    assert [(record.step_key, record.status) for record in _wait(run).list_step_statuses()] == [
        ("load", StepStatus.SUCCEEDED)
    ]


def test_a_run_refuses_a_network_with_unsaved_changes() -> None:
    project = _save_two_versions()
    held = project.get_network("baseline")
    held.description = "an edit not yet saved"

    with pytest.raises(UnsavedNetworkError, match="'base'.*'baseline'"):
        _build_workflow().run(base=held)


def test_a_run_refuses_a_network_never_saved() -> None:
    with pytest.raises(UnsavedNetworkError, match="'base'.*'baseline'"):
        _build_workflow().run(base=Network(name="baseline", framework="acme-fw"))
