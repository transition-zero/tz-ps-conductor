"""Start a run of a stored workflow version from Python, as the HTTP route will call it."""

from __future__ import annotations

from collections.abc import Callable
from types import ModuleType

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import IdempotencyConflictError, WorkflowRunInProgressError
from tz_ps_models import NetworkRef, WorkflowRunStatus
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    EarlierRunOfAnotherWorkflowError,
    InvalidRunValuesError,
    ProjectWorkflows,
    StoredWorkflow,
    UnknownStepError,
    Var,
    Workflow,
)
from tz_ps_workflow.steps import load, save

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_workflow_run_store

_NAME = "raise-gas"

_NETWORK = "base"

_OTHER_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="costs.set_fuel_cost", version=1)
def set_fuel_cost(net: Network) -> Network:
    return net
"""


@pytest.fixture()
def workflows() -> ProjectWorkflows:
    return ProjectWorkflows.get(RUN_PROJECT)


@pytest.fixture()
def base() -> NetworkRef:
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = RUN_PROJECT
    network.add_component("Bus", "bus")
    network.save(title="v1")
    return NetworkRef(project=RUN_PROJECT, name=_NETWORK)


def _build(name: str = _NAME) -> Workflow:
    return (
        Workflow(name)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _store(workflows: ProjectWorkflows, name: str = _NAME) -> StoredWorkflow:
    return workflows.add(_build(name), title="First")


def _read_current_version(base: NetworkRef) -> str:
    return Project.get(base.project).get_network_record(base.name).version.version_id


def test_a_run_of_a_stored_workflow_records_the_version_it_runs(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    run = stored.run(base=base)

    # Assert
    request = get_workflow_run_store().get(run.run_id).request
    assert request.workflow_version_id == stored.version.version_id
    assert (request.project, request.workflow_name) == (RUN_PROJECT, _NAME)


def test_a_run_of_a_stored_workflow_runs_the_code_that_the_version_stores(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    run = stored.run(base=base)

    # Assert
    assert get_workflow_run_store().get(run.run_id).request.code_hash == stored.version.code_hash


def test_a_run_started_after_the_builder_is_edited_runs_the_stored_version(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """``workflow`` is the builder a modeller edits before a save. A run started after such
    an edit still runs the version it records, never the unsaved graph."""
    # Arrange
    stored = _store(workflows)
    stored.workflow.add_variable("fuel_cost", float, default=3.0)

    # Act
    run = stored.run(base=base)

    # Assert
    request = get_workflow_run_store().get(run.run_id).request
    assert request.code_hash == stored.version.code_hash
    assert "fuel_cost" not in request.values


def test_a_network_variable_that_names_a_network_no_project_holds_is_one_failure(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A missing network is a refused value of its variable, so it is listed beside every
    other refused value rather than ending the check on its own."""
    # Arrange
    stored = _store(workflows)
    absent = NetworkRef(project=RUN_PROJECT, name="no-such-network")

    # Act
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(base=absent, step_mw="twenty")

    # Assert
    assert [failure.variable for failure in refused.value.failures] == ["base", "step_mw"]


def test_a_keyed_retry_answers_the_first_run_after_the_network_advances(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A retry under one key must answer the first run. The values, including the pinned
    network version, are built before the key is checked, so a network that advanced
    between the two calls made the retry look like a different request."""
    # Arrange
    stored = _store(workflows)
    first = stored.run(base=base, idempotency_key="retry-1")
    network = Project.get(RUN_PROJECT).get_network(_NETWORK)
    network.save(title="v2")

    # Act
    retried = stored.run(base=base, idempotency_key="retry-1")

    # Assert
    assert retried.run_id == first.run_id


def test_a_keyed_retry_naming_a_version_answers_the_first_run_after_it_stops_being_current(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The second case: the start named the version explicitly. Resolving first refused the
    retry outright, because a stored run must use the current version, so the retry never
    reached the key at all."""
    # Arrange
    stored = _store(workflows)
    pinned = base.model_copy(update={"version_id": _read_current_version(base)})
    first = stored.run(base=pinned, idempotency_key="retry-2")
    Project.get(RUN_PROJECT).get_network(_NETWORK).save(title="v2")

    # Act
    retried = stored.run(base=pinned, idempotency_key="retry-2")

    # Assert
    assert retried.run_id == first.run_id


def test_a_run_of_a_stored_workflow_runs_to_its_end(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    run = get_finished_run(stored.run(base=base))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED


def test_a_save_during_a_run_leaves_the_run_on_the_version_it_started_with(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    run = stored.run(base=base)

    # Act
    saved = workflows.save(
        _build().add_variable("note", str, default=""),
        title="Second",
        expected_version_id=stored.version.version_id,
    )

    # Assert
    assert saved.version.version_id != stored.version.version_id
    request = get_workflow_run_store().get(run.run_id).request
    assert request.workflow_version_id == stored.version.version_id
    assert request.code_hash == stored.version.code_hash


def test_a_second_run_of_a_live_stored_workflow_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    first = stored.run(base=base)

    # Act, Assert
    with pytest.raises(WorkflowRunInProgressError) as refused:
        stored.run(base=base)
    assert refused.value.run_id == first.run_id


def test_two_refused_values_answer_one_error_that_holds_both(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(step_mw="twenty")

    # Assert
    assert [failure.variable for failure in refused.value.failures] == ["base", "step_mw"]


def test_a_variable_that_the_workflow_does_not_declare_is_one_failure(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(base=base, fuel_cost=3.0)

    # Assert
    assert [failure.variable for failure in refused.value.failures] == ["fuel_cost"]


def test_a_network_variable_that_names_a_version_that_is_not_current_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    first_version = _read_current_version(base)
    network = Project.get(RUN_PROJECT).get_network(_NETWORK)
    network.add_component("Bus", "second")
    network.save(title="v2")

    # Act
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(base=base.model_copy(update={"version_id": first_version}))

    # Assert
    failure = refused.value.failures[0]
    assert failure.variable == "base"
    assert first_version in failure.message


def test_a_network_variable_that_names_the_current_version_is_taken(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    current = _read_current_version(base)

    # Act
    run = stored.run(base=base.model_copy(update={"version_id": current}))

    # Assert
    assert run.values["base"] == base.model_copy(update={"version_id": current})


def test_a_network_variable_with_no_version_is_pinned_to_the_current_version(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)

    # Act
    run = stored.run(base=base)

    # Assert
    assert run.values["base"] == base.model_copy(update={"version_id": _read_current_version(base)})


def test_a_step_that_this_process_does_not_install_is_refused_before_the_run_is_recorded(
    workflows: ProjectWorkflows,
    build_step_module: Callable[[str, str], ModuleType],
) -> None:
    """The save refuses it, so no run can name it: ``_validate_every_step_is_installed``
    reads the required steps, because ``open`` parses the stored text and the parser
    refuses an import no entry point announces."""
    # Arrange
    steps = build_step_module("my_cost_steps", _OTHER_STEPS)
    built = (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("fuel", steps.set_fuel_cost)
    )

    # Act, Assert
    with pytest.raises(UnknownStepError):
        workflows.add(built, title="With a step no entry point announces")
    assert get_workflow_run_store().list() == []


def test_a_keyed_retry_with_a_different_stop_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The identity a key is compared on left out the start and the stop, so a retry that
    asked to stop somewhere else answered the first run instead of refusing."""
    # Arrange
    stored = _store(workflows)
    get_finished_run(stored.run(base=base, idempotency_key="stop-1"))

    # Act and assert
    with pytest.raises(IdempotencyConflictError):
        stored.run(base=base, up_to="load", idempotency_key="stop-1")


def test_a_run_from_another_project_workflow_of_the_same_name_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """Two projects can each hold a workflow of one name. The check compared the name alone,
    so the other project's run passed it, and the new run was then recorded under that
    project rather than this one."""
    # Arrange
    Project.create("Other")
    other = ProjectWorkflows.get("Other").add(_build(), title="First")
    elsewhere = get_finished_run(other.run(base=base))
    stored = _store(workflows)

    # Act and assert
    with pytest.raises(EarlierRunOfAnotherWorkflowError):
        stored.run_from(elsewhere, "save", base=base)


def test_a_run_from_an_earlier_version_is_recorded_on_the_version_it_runs(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The run took its version from the earlier run, so a start from a version 1 run on a
    version 2 workflow ran version 2's graph and recorded version 1."""
    # Arrange
    first = _store(workflows)
    earlier = get_finished_run(first.run(base=base))
    second = workflows.save(
        _build().add_variable("note", str, default=""),
        title="Second",
        expected_version_id=first.version.version_id,
    )

    # Act
    run = second.run_from(earlier, "save", base=base)

    # Assert
    record = get_workflow_run_store().get(run.run_id)
    assert record.request.workflow_version_id == second.version.version_id
