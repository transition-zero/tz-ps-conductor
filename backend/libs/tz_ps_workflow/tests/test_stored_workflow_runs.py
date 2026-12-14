"""Start a run of a stored workflow version from Python, as the HTTP route will call it."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from types import ModuleType

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import IdempotencyConflictError, WorkflowRunInProgressError
from tz_ps_models import (
    NetworkRef,
    RecordResult,
    WorkflowKey,
    WorkflowRunStatus,
    WorkflowVersionInfo,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import (
    EarlierRunNotStoredError,
    EarlierRunOfAnotherWorkflowError,
    InvalidRunValuesError,
    ProjectWorkflows,
    StoredWorkflow,
    UnknownStepError,
    Var,
    Workflow,
    WorkflowRun,
    list_saved_versions,
)
from tz_ps_workflow.steps import load, save

from tz_ps_conductor import Network, Project
from tz_ps_conductor.dependencies import get_workflow_run_store

_NAME = "raise-gas"

_NETWORK = "base"

_RENAMED_PROJECT = "run-project-2"

_MOVED_NAME = "raise-gas-moved"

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


def test_a_network_variable_of_another_framework_is_refused(
    workflows: ProjectWorkflows,
) -> None:
    """The stored run read the record for its version id alone, so it took a network of
    another framework where a run of a builder refuses one."""
    # Arrange
    other = Network(name="other-framework", framework="calliope")
    other.project_name = RUN_PROJECT
    other.save(title="v1")
    stored = _store(workflows)

    # Act, Assert
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(base=NetworkRef(project=RUN_PROJECT, name="other-framework"))

    assert "must be a PyPSA network" in str(refused.value)
    assert get_workflow_run_store().list() == []


def test_a_run_after_a_rename_writes_the_code_of_the_version_it_names(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A rename writes no version, and ``open`` gives the builder the new name for the next
    save. The run regenerated its text from that builder, so it recorded a code hash that
    the version it names does not hold."""
    # Arrange
    first = _store(workflows)
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=first.version.version_id)
    opened = workflows.open("cut-gas")

    # Act
    run = opened.run(base=base)

    # Assert
    record = get_workflow_run_store().get(run.run_id).request
    assert (record.workflow_version_id, record.code_hash) == (
        opened.version.version_id,
        opened.version.code_hash,
    )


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


def test_a_keyed_retry_after_the_workflow_is_saved_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A run takes the version that is current when it starts, so the comparison must leave
    the stored version out: it refused the retry for a change the caller did not make."""
    # Arrange
    first = _store(workflows)
    started = first.run(base=base, idempotency_key="retry-3")
    workflows.save(
        _build().add_variable("note", str, default=""),
        title="Second",
        expected_version_id=first.version.version_id,
    )

    # Act
    retried = workflows.open(_NAME).run(base=base, idempotency_key="retry-3")

    # Assert
    assert retried.run_id == started.run_id


def test_a_value_the_type_only_takes_after_a_conversion_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A value a route took from JSON went through a lax conversion before the strict check,
    so ``"20"`` reached a float variable as ``20.0`` and the check never saw the string."""
    # Arrange
    stored = _store(workflows)

    # Act, Assert
    with pytest.raises(InvalidRunValuesError) as refused:
        stored.run(base=base, step_mw="20")

    assert "step_mw" in str(refused.value)
    assert get_workflow_run_store().list() == []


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


def test_a_live_run_from_before_a_rename_refuses_a_run_under_the_new_name(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    first = stored.run(base=base)
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act, Assert
    with pytest.raises(WorkflowRunInProgressError) as refused:
        workflows.open("cut-gas").run(base=base)
    assert refused.value.run_id == first.run_id


def test_a_start_that_races_a_rename_and_a_new_workflow_under_the_name_keys_on_its_own(
    workflows: ProjectWorkflows, base: NetworkRef, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    first = _store(workflows)
    workflows.save(_build(), title="Second", expected_version_id=first.version.version_id)
    warehouse = workflows.warehouse
    list_versions = warehouse.list_versions
    raced: list[WorkflowKey] = []

    def list_versions_after_the_race(key: WorkflowKey) -> Sequence[WorkflowVersionInfo]:
        if not raced:
            raced.append(key)
            current = workflows.get_record(_NAME).version.version_id
            workflows.rename(_NAME, to_name="cut-gas", expected_version_id=current)
            _store(workflows)
        return list_versions(key)

    monkeypatch.setattr(warehouse, "list_versions", list_versions_after_the_race)
    opened = workflows.open(_NAME)

    # Act
    run = opened.run(base=base)

    # Assert
    recorded = get_workflow_run_store().get(run.run_id).request
    assert recorded.workflow_first_version_id == first.version.version_id


def test_a_live_run_that_names_no_first_version_refuses_a_run_of_its_workflow_renamed(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    store = get_workflow_run_store()
    started = get_finished_run(stored.run(base=base)).run_id
    legacy = store.get(started).request.model_copy(update={"workflow_first_version_id": None})
    store.create("legacy", legacy, executor_id="executor-1")
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act, Assert
    with pytest.raises(WorkflowRunInProgressError) as refused:
        workflows.open("cut-gas").run(base=base)
    assert refused.value.run_id == "legacy"


def test_a_keyed_retry_through_a_handle_kept_across_a_rename_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    first = get_finished_run(stored.run(base=base, idempotency_key="renamed-1"))
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    retried = stored.run(base=base, idempotency_key="renamed-1")

    # Assert
    assert retried.run_id == first.run_id


def test_a_keyed_retry_through_a_handle_opened_after_a_rename_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    first = get_finished_run(stored.run(base=base, idempotency_key="renamed-2"))
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    retried = workflows.open("cut-gas").run(base=base, idempotency_key="renamed-2")

    # Assert
    assert retried.run_id == first.run_id


def test_a_keyed_retry_of_a_run_that_names_no_first_version_answers_it_after_a_rename(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    store = get_workflow_run_store()
    started = get_finished_run(stored.run(base=base)).run_id
    legacy = store.get(started).request.model_copy(update={"workflow_first_version_id": None})
    first = store.create("legacy", legacy, executor_id="executor-1", idempotency_key="renamed-4")
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    retried = workflows.open("cut-gas").run(base=base, idempotency_key="renamed-4")

    # Assert
    assert retried.run_id == first.run_id


def test_a_keyed_retry_of_a_run_that_names_no_first_version_through_a_handle_kept_across_a_rename(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    store = get_workflow_run_store()
    started = get_finished_run(stored.run(base=base)).run_id
    legacy = store.get(started).request.model_copy(update={"workflow_first_version_id": None})
    first = store.create("legacy", legacy, executor_id="executor-1", idempotency_key="renamed-5")
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    retried = stored.run(base=base, idempotency_key="renamed-5")

    # Assert
    assert retried.run_id == first.run_id


def test_a_keyed_retry_of_a_run_from_that_names_no_first_version_through_a_kept_handle(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    store = get_workflow_run_store()
    earlier = get_finished_run(stored.run(base=base))
    started = get_finished_run(stored.run_from(earlier, "save")).run_id
    legacy = store.get(started).request.model_copy(update={"workflow_first_version_id": None})
    first = store.create("legacy", legacy, executor_id="executor-1", idempotency_key="renamed-6")
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    retried = stored.run_from(earlier, "save", idempotency_key="renamed-6")

    # Assert
    assert retried.run_id == first.run_id


def test_a_live_run_that_names_no_first_version_refuses_a_run_after_a_project_rename(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    store = get_workflow_run_store()
    started = get_finished_run(stored.run(base=base)).run_id
    legacy = store.get(started).request.model_copy(update={"workflow_first_version_id": None})
    store.create("legacy", legacy, executor_id="executor-1")
    Project.get(RUN_PROJECT).rename(_RENAMED_PROJECT)
    moved = ProjectWorkflows.get(_RENAMED_PROJECT).open(_NAME)
    moved_base = NetworkRef(project=_RENAMED_PROJECT, name=_NETWORK)

    # Act, Assert
    with pytest.raises(WorkflowRunInProgressError) as refused:
        moved.run(base=moved_base)
    assert refused.value.run_id == "legacy"


def test_a_keyed_retry_through_a_new_workflow_that_took_the_name_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    get_finished_run(stored.run(base=base, idempotency_key="renamed-3"))
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)
    replacement = _store(workflows)

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        replacement.run(base=base, idempotency_key="renamed-3")


def test_a_renamed_workflow_keeps_the_versions_its_runs_saved(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    stored = _store(workflows)
    run = get_finished_run(stored.run(base=base))
    workflows.rename(_NAME, to_name="cut-gas", expected_version_id=stored.version.version_id)

    # Act
    saved = list_saved_versions(RUN_PROJECT, "cut-gas")

    # Assert
    assert [save.workflow_run_id for save in saved] == [run.run_id]
    assert list_saved_versions(RUN_PROJECT, _NAME) == []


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
    """The identity a key is compared on holds where the run stops, so a retry that asks to
    stop somewhere else is another request."""
    # Arrange
    stored = _store(workflows)
    get_finished_run(stored.run(base=base, idempotency_key="stop-1"))

    # Act and assert
    with pytest.raises(IdempotencyConflictError):
        stored.run(base=base, up_to="load", idempotency_key="stop-1")


def test_a_run_from_another_project_workflow_of_the_same_name_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """Two projects can each hold a workflow of one name, so the name alone is not the
    workflow."""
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
    """A run from a step runs the graph of the version it starts, so it records that
    version, not the version the earlier run ran."""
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


def test_a_run_from_a_step_names_each_inherited_value_the_new_version_refuses(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A continuation takes the earlier run's value for a variable the caller leaves out, and
    the new version can give that variable another type. Every refused value comes back in one
    error, as a start's values do, so the caller sees which variable to give a value."""
    # Arrange
    first = _store(workflows)
    earlier = get_finished_run(first.run(base=base))
    second = workflows.save(
        _build_with_text_step_mw(), title="Second", expected_version_id=first.version.version_id
    )

    # Act, Assert
    with pytest.raises(InvalidRunValuesError) as refused:
        second.run_from(earlier, "save")

    assert [failure.variable for failure in refused.value.failures] == ["step_mw"]
    assert "20.0" in str(refused.value)


def test_a_run_from_a_step_names_a_refused_inherited_value_beside_a_refused_given_one(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """Every refused value of a start comes back in one error, so a form shows each one at
    once. The inherited value and the given value are read in one pass for that reason."""
    # Arrange
    first = _store(workflows)
    earlier = get_finished_run(first.run(base=base))
    second = workflows.save(
        _build_with_text_step_mw(), title="Second", expected_version_id=first.version.version_id
    )

    # Act, Assert
    with pytest.raises(InvalidRunValuesError) as refused:
        second.run_from(earlier, "save", stepmw="twenty")

    assert [failure.variable for failure in refused.value.failures] == ["stepmw", "step_mw"]


def test_a_run_from_a_run_of_a_builder_of_the_same_name_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A builder that a notebook ran names no stored version, and its code is not this
    version's even where the two share a project and a name."""
    # Arrange
    stored = _store(workflows)
    elsewhere = get_finished_run(_build().run(project=RUN_PROJECT, base=base))

    # Act, Assert
    with pytest.raises(EarlierRunNotStoredError):
        stored.run_from(elsewhere, "save", base=base)


def test_a_keyed_retry_that_names_another_version_of_a_network_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A continuation can name a version that is not current, so the version a caller gives
    is part of the request, where a start that gives none takes whatever is current."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    pinned = earlier.values["base"]
    assert isinstance(pinned, NetworkRef)
    current = pinned.model_copy(update={"version_id": _read_current_version(base)})
    assert current != pinned
    get_finished_run(stored.run_from(earlier, "save", base=pinned, idempotency_key="version-1"))

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        stored.run_from(earlier, "save", base=current, idempotency_key="version-1")


def test_a_run_from_a_step_refuses_an_inherited_network_of_another_framework(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The value the earlier run gave is read by this version's rules, so a version that asks
    the variable for another framework refuses the network that run pinned."""
    # Arrange
    first = _store(workflows)
    earlier = get_finished_run(first.run(base=base))
    second = workflows.save(
        _build_with_a_calliope_base(), title="Second", expected_version_id=first.version.version_id
    )

    # Act, Assert
    with pytest.raises(InvalidRunValuesError) as refused:
        second.run_from(earlier, "save")

    assert [failure.variable for failure in refused.value.failures] == ["base"]
    assert "must be a calliope network" in str(refused.value)


def test_a_keyed_retry_that_leaves_out_a_value_the_first_start_gave_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A variable the body leaves out takes the earlier run's value, so a retry that leaves
    out what the first start gave asks to run another value."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base, step_mw=20.0))
    get_finished_run(stored.run_from(earlier, "save", step_mw=30.0, idempotency_key="value-1"))

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        stored.run_from(earlier, "save", idempotency_key="value-1")


def test_a_keyed_retry_that_gives_a_value_the_first_start_inherited_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A variable the body leaves out keeps the earlier run's value, and a network the body
    names takes the current version, so a retry that names what the first start inherited
    asks to run another version."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    assert earlier.values["base"] != base.model_copy(
        update={"version_id": _read_current_version(base)}
    )
    get_finished_run(stored.run_from(earlier, "save", idempotency_key="given-1"))

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        stored.run_from(earlier, "save", base=base, idempotency_key="given-1")


def test_a_keyed_retry_that_names_a_stop_this_version_lost_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The comparison reads the stop key the caller gave, and not the graph: a save between a
    start and its retry is not a change the caller made."""
    # Arrange
    first = _store(workflows)
    started = first.run(base=base, up_to="save", idempotency_key="stop-2")
    workflows.save(
        _build_without_a_save(), title="Second", expected_version_id=first.version.version_id
    )

    # Act
    retried = workflows.open(_NAME).run(base=base, up_to="save", idempotency_key="stop-2")

    # Assert
    assert retried.run_id == started.run_id


def _build_with_a_calliope_base() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework="calliope")
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_without_a_save() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
    )


def _build_with_text_step_mw() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("step_mw", str, default="twenty")
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def test_a_run_from_a_step_keeps_the_version_that_the_earlier_run_pinned(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The workflow saves a new version of its own network, so the version the earlier run
    pinned is no longer current. A fresh start takes the current version alone, and the
    continuation keeps the pinned one, because it reuses outputs worked out from it."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    pinned = earlier.values["base"]
    assert pinned != base.model_copy(update={"version_id": _read_current_version(base)})

    # Act
    run = stored.workflow.run_from(earlier, "save")

    # Assert
    assert run.values["base"] == pinned


def _build_with_numeric_text_step_mw() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("step_mw", str, default="20")
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _mark_the_outputs_deleted(run_id: str) -> None:
    store = get_workflow_run_store()
    used_at = store.get(run_id).outputs_used_at
    assert store.mark_outputs_deleted(run_id, used_at) is RecordResult.APPLIED


def test_a_keyed_retry_after_a_sweep_of_the_earlier_outputs_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A retry asks for the run the key holds, so a sweep of the outputs it reused does not
    refuse it. The sweep takes the continuation's own outputs first, because a run from a step
    holds the outputs it reuses until its own go."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    started = get_finished_run(stored.run_from(earlier, "save", idempotency_key="swept-1"))
    _mark_the_outputs_deleted(started.run_id)
    _mark_the_outputs_deleted(earlier.run_id)

    # Act
    retried = stored.run_from(earlier, "save", idempotency_key="swept-1")

    # Assert
    assert retried.run_id == started.run_id


def test_a_keyed_retry_that_names_a_start_this_version_lost_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The comparison reads the start key the caller gave, and not the graph, as the stop key
    comparison does: a save between a start and its retry is not a change the caller made."""
    # Arrange
    first = _store(workflows)
    earlier = get_finished_run(first.run(base=base))
    started = get_finished_run(first.run_from(earlier, "save", idempotency_key="start-3"))
    workflows.save(
        _build_without_a_save(), title="Second", expected_version_id=first.version.version_id
    )

    # Act
    retried = workflows.open(_NAME).run_from(earlier, "save", idempotency_key="start-3")

    # Assert
    assert retried.run_id == started.run_id


def test_a_run_from_a_step_by_a_builder_records_no_stored_version(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The builder's own code runs, so the run names no version: a record that named the
    earlier run's version would say that the stored code ran."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))

    # Act
    run = get_finished_run(stored.workflow.run_from(earlier, "save"))

    # Assert
    assert get_workflow_run_store().get(run.run_id).request.workflow_version_id is None


def test_a_keyed_retry_of_a_converted_inherited_value_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The first start reads an inherited value through this version's type and stores what it
    read, so the comparison must read the earlier value the same way."""
    # Arrange
    first = workflows.add(_build_with_numeric_text_step_mw(), title="First")
    earlier = get_finished_run(first.run(base=base))
    second = workflows.save(_build(), title="Second", expected_version_id=first.version.version_id)
    started = get_finished_run(second.run_from(earlier, "save", idempotency_key="inherit-4"))
    assert get_workflow_run_store().get(started.run_id).request.values["step_mw"] == 20.0

    # Act
    retried = second.run_from(earlier, "save", idempotency_key="inherit-4")

    # Assert
    assert retried.run_id == started.run_id


def test_a_run_from_a_step_of_a_run_made_under_an_earlier_project_name_is_allowed(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A run keeps the project name it started under, and a rename does not rewrite it, so the
    name alone does not say which project the earlier run belongs to."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    Project.get(RUN_PROJECT).rename(_RENAMED_PROJECT)
    moved = ProjectWorkflows.get(_RENAMED_PROJECT).open(_NAME)

    # Act
    run = get_finished_run(moved.run_from(earlier, "save"))

    # Assert
    assert get_workflow_run_store().get(run.run_id).request.project == _RENAMED_PROJECT


def test_a_run_from_a_step_of_a_run_of_the_project_that_freed_this_name_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A new project can take the name a rename freed and hold a workflow of the same name.
    Its workflow reuses no outputs of the runs the earlier project made under that name."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    Project.get(RUN_PROJECT).rename(_RENAMED_PROJECT)
    Project.create(RUN_PROJECT)
    again = ProjectWorkflows.get(RUN_PROJECT).add(_build(), title="First")

    # Act, Assert
    with pytest.raises(EarlierRunOfAnotherWorkflowError):
        again.run_from(earlier, "save")


def test_a_keyed_retry_after_a_rename_of_an_inherited_network_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A retry inherits the network under the name it has now, and the first start stored the
    name of its own moment, so the comparison must read both sides under one name."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    started = get_finished_run(stored.run_from(earlier, "save", idempotency_key="moved-5"))
    Project.get(RUN_PROJECT).rename_network(_NETWORK, "base-moved")

    # Act
    retried = stored.run_from(earlier, "save", idempotency_key="moved-5")

    # Assert
    assert retried.run_id == started.run_id


def test_a_keyed_retry_after_a_save_that_changes_a_variable_type_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The first start read each inherited value through the types of its own version, so a
    save after it must not make the same retry read as another request."""
    # Arrange
    first = workflows.add(_build_with_numeric_text_step_mw(), title="First")
    earlier = get_finished_run(first.run(base=base))
    started = get_finished_run(first.run_from(earlier, "save", idempotency_key="typed-6"))
    workflows.save(_build(), title="Second", expected_version_id=first.version.version_id)

    # Act
    retried = workflows.open(_NAME).run_from(earlier, "save", idempotency_key="typed-6")

    # Assert
    assert retried.run_id == started.run_id


def test_a_run_from_a_step_of_a_run_made_under_an_earlier_workflow_name_is_allowed(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A move keeps every version of a workflow, and the run records the name of its own
    moment, so the earlier run of a workflow that moved since names the name it had then."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    moved = workflows.save(
        _build(_MOVED_NAME),
        title="Second",
        expected_version_id=stored.version.version_id,
        moved_from=_NAME,
    )

    # Act
    run = get_finished_run(moved.run_from(earlier, "save"))

    # Assert
    assert get_workflow_run_store().get(run.run_id).request.from_run_id == earlier.run_id


def test_a_run_from_a_step_of_a_run_of_the_workflow_that_freed_this_name_is_refused(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """A new workflow can take the name a rename freed, and it reuses no outputs of the runs
    that the workflow which held that name made."""
    # Arrange
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    workflows.rename(_NAME, to_name=_MOVED_NAME, expected_version_id=stored.version.version_id)
    again = workflows.add(_build(), title="First")

    # Act, Assert
    with pytest.raises(EarlierRunOfAnotherWorkflowError):
        again.run_from(earlier, "save")


def test_a_run_from_through_a_handle_kept_across_a_rename_refuses_a_run_of_the_new_workflow(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The handle still names the name its workflow left, which a new workflow now holds."""
    # Arrange
    stored = _store(workflows)
    workflows.rename(_NAME, to_name=_MOVED_NAME, expected_version_id=stored.version.version_id)
    replacement = workflows.add(_build(), title="First")
    replacement_run = get_finished_run(replacement.run(base=base))

    # Act, Assert
    with pytest.raises(EarlierRunOfAnotherWorkflowError):
        stored.run_from(replacement_run, "save")


def test_a_keyed_retry_that_names_a_network_a_rename_moved_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """The caller names the network as it stood at the first start, and that start stored the
    name of its own moment, so one rename between the two is not another request."""
    # Arrange
    stored = _store(workflows)
    started = get_finished_run(stored.run(base=base, idempotency_key="named-7"))
    Project.get(RUN_PROJECT).rename_network(_NETWORK, "base-moved")

    # Act
    retried = stored.run(base=base, idempotency_key="named-7")

    # Assert
    assert retried.run_id == started.run_id


def test_a_keyed_retry_that_names_another_network_is_a_different_request(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """One name for each network on both sides of the comparison, and no more: a retry that
    names a network the first start did not run is another request."""
    # Arrange
    stored = _store(workflows)
    other = Network(name="other", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    other.project_name = RUN_PROJECT
    other.add_component("Bus", "bus")
    other.save(title="v1")
    get_finished_run(stored.run(base=base, idempotency_key="other-8"))

    # Act, Assert
    with pytest.raises(IdempotencyConflictError):
        stored.run(base=NetworkRef(project=RUN_PROJECT, name="other"), idempotency_key="other-8")


def test_a_keyed_retry_after_a_swap_of_two_network_names_answers_the_first_run(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    """An inherited value comes in under the name its network has now, so the comparison must
    not read it through the renames a second time: a name that one rename freed and another
    took would move the value to a third network."""
    # Arrange
    stored = _store(workflows)
    other = Network(name="other", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    other.project_name = RUN_PROJECT
    other.add_component("Bus", "bus")
    other.save(title="v1")
    earlier = get_finished_run(stored.run(base=base))
    started = get_finished_run(stored.run_from(earlier, "save", idempotency_key="swap-9"))
    project = Project.get(RUN_PROJECT)
    project.rename_network("other", "third")
    project.rename_network(_NETWORK, "other")

    # Act
    retried = stored.run_from(earlier, "save", idempotency_key="swap-9")

    # Assert
    assert retried.run_id == started.run_id


def _restore_the_version_before_a_move(
    workflows: ProjectWorkflows, base: NetworkRef
) -> tuple[StoredWorkflow, WorkflowRun]:
    stored = _store(workflows)
    earlier = get_finished_run(stored.run(base=base))
    moved = workflows.save(
        _build(_MOVED_NAME),
        title="Second",
        expected_version_id=stored.version.version_id,
        moved_from=_NAME,
    )
    workflows.restore_version(
        _MOVED_NAME, stored.version.version_id, expected_version_id=moved.version.version_id
    )
    return workflows.open(_MOVED_NAME), earlier


def test_a_run_of_a_version_from_before_a_move_records_the_name_it_is_stored_under(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    restored, _ = _restore_the_version_before_a_move(workflows, base)

    # Act
    run = restored.run(base=base)

    # Assert
    request = get_workflow_run_store().get(run.run_id).request
    assert (request.workflow_name, request.code_hash) == (
        _MOVED_NAME,
        restored.version.code_hash,
    )


def test_a_run_from_a_step_of_a_version_from_before_a_move_records_the_name_it_is_stored_under(
    workflows: ProjectWorkflows, base: NetworkRef
) -> None:
    # Arrange
    restored, earlier = _restore_the_version_before_a_move(workflows, base)

    # Act
    run = get_finished_run(restored.run_from(earlier, "save"))

    # Assert
    assert get_workflow_run_store().get(run.run_id).request.workflow_name == _MOVED_NAME
