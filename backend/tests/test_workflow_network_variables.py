from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_models import NetworkRef, StepStatus, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_testing.workflow_steps import load
from tz_ps_workflow import FrameworkMismatchError, UnsavedNetworkError, Var, Workflow

from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

pytestmark = pytest.mark.usefixtures("acme_framework", "run_project")


def _build_workflow(framework: str = "acme-fw") -> Workflow:
    return (
        Workflow("pinned")
        .add_network_variable("base", framework=framework)
        .add_step("load", load, Var("base"))
    )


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
    run = _build_workflow().run(
        project=RUN_PROJECT, base=NetworkRef(project="acme", name="baseline")
    )

    # Assert
    assert run.values["base"] == NetworkRef(project="acme", name="baseline", version_id=current)
    assert get_finished_run(run).get_status().status is WorkflowRunStatus.SUCCEEDED


def test_the_run_record_keeps_the_pinned_version_of_a_network_ref() -> None:
    # Arrange
    project = _save_two_versions()
    current = project.get_network_record("baseline").version.version_id

    # Act
    run = get_finished_run(
        _build_workflow().run(project=RUN_PROJECT, base=NetworkRef(project="acme", name="baseline"))
    )

    # Assert
    values = get_workflow_run_store().get(run.run_id).request.values
    assert values == {"base": {"project": "acme", "name": "baseline", "version_id": current}}


def test_a_run_keeps_a_network_ref_that_names_its_version() -> None:
    project = _save_two_versions()
    first = project.list_versions("baseline")[0].version_id
    pinned = NetworkRef(project="acme", name="baseline", version_id=first)

    run = _build_workflow().run(project=RUN_PROJECT, base=pinned)

    assert run.values["base"] == pinned
    get_finished_run(run)


def test_a_run_takes_a_saved_network_as_the_version_it_holds() -> None:
    # Arrange
    project = _save_two_versions()
    first = project.list_versions("baseline")[0].version_id
    held = project.get_network("baseline", version_id=first)

    # Act
    run = _build_workflow().run(project=RUN_PROJECT, base=held)

    # Assert
    assert run.values["base"] == NetworkRef(project="acme", name="baseline", version_id=first)
    assert list_step_keys_and_statuses(get_finished_run(run)) == [("load", StepStatus.SUCCEEDED)]


def test_a_run_refuses_a_network_with_unsaved_changes() -> None:
    project = _save_two_versions()
    held = project.get_network("baseline")
    held.description = "an edit not yet saved"

    with pytest.raises(UnsavedNetworkError, match="'base'.*'baseline'"):
        _build_workflow().run(project=RUN_PROJECT, base=held)


def test_a_run_refuses_a_network_never_saved() -> None:
    with pytest.raises(UnsavedNetworkError, match="'base'.*'baseline'"):
        _build_workflow().run(
            project=RUN_PROJECT, base=Network(name="baseline", framework="acme-fw")
        )


@pytest.mark.parametrize(
    "given",
    [
        lambda: NetworkRef(project="acme", name="baseline"),
        lambda: NetworkRef(
            project="acme",
            name="baseline",
            version_id=Project.get("acme").list_versions("baseline")[0].version_id,
        ),
        lambda: Project.get("acme").get_network("baseline"),
    ],
    ids=["current-version", "pinned-version", "saved-network"],
)
def test_a_run_refuses_a_network_of_another_framework_before_any_step(
    given: Callable[[], object],
) -> None:
    # Arrange
    project = _save_two_versions()
    versions = project.list_versions("baseline")

    # Act
    with pytest.raises(
        FrameworkMismatchError, match="the variable 'base' must be a pypsa network; 'baseline' is "
    ) as refusal:
        _build_workflow("pypsa").run(project=RUN_PROJECT, base=given())

    # Assert
    assert (str(refusal.value), get_workflow_run_store().list()) == (
        "the variable 'base' must be a pypsa network; 'baseline' is acme-fw",
        [],
    )
    assert project.list_versions("baseline") == versions


def test_a_run_takes_a_network_whose_framework_differs_in_case_alone() -> None:
    _save_two_versions()

    run = _build_workflow("ACME-FW").run(
        project=RUN_PROJECT, base=NetworkRef(project="acme", name="baseline")
    )

    assert list_step_keys_and_statuses(get_finished_run(run)) == [("load", StepStatus.SUCCEEDED)]
