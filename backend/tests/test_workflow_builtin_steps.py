from __future__ import annotations

import math

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    AuthoringStep,
    DimensionLabel,
    NetworkDimension,
    NetworkRef,
    StepStatus,
    VersionInfo,
    WorkflowRunStatus,
)
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_testing.workflow_steps import build_network_ref, save_another_version
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.errors import InvalidOperandError
from tz_ps_workflow.steps import (
    Add,
    ComponentId,
    Scale,
    Set,
    check_predicate,
    load,
    save,
    update_component,
)

from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


def _save_short_of_supply(*, has_gas: bool = True) -> VersionInfo:
    """One bus, one load, and one gas generator of 30 MW, which holds a series too."""
    Project.create("Demo")
    network = Network(name="short-of-supply", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[100.0, 80.0])
    generator = "gas" if has_gas else "coal"
    network.add_component("Generator", generator, bus="bus", p_nom=30.0, p_max_pu=[1.0, 0.9])
    return network.save(title="v1")


def _base() -> NetworkRef:
    return NetworkRef(project="Demo", name="short-of-supply")


def _build_raise_gas(*changes: tuple[str, object]) -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_variable("step_mw", float, default=20.0)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
        .add_step(
            "raise", update_component, Output("check-gas"), "Generator", "gas", **dict(changes)
        )
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _read_failure(run: WorkflowRun, step_key: str) -> tuple[str | None, str | None]:
    record = next(record for record in run.list_step_statuses() if record.step_key == step_key)
    return record.error_type, record.error_message


def test_load_check_change_and_save_make_one_new_version() -> None:
    # Arrange
    first = _save_short_of_supply()

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_nom", Add(Var("step_mw")))).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    project = Project.get("Demo")
    versions = project.list_versions("short-of-supply")
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert [version.version_id for version in versions][0] == first.version_id
    assert len(versions) == 2
    saved = versions[-1]
    assert saved.parent_version_id == first.version_id
    assert saved.authoring_step == AuthoringStep(workflow_run_id=run.run_id, step_key="save")
    assert project.get_network_record("short-of-supply").version.version_id == saved.version_id
    gas = project.get_network("short-of-supply").get_component_handle("Generator", "gas")
    assert gas.find_value("p_nom") == 50.0


def test_a_network_with_no_gas_generator_fails_at_the_check() -> None:
    # Arrange
    _save_short_of_supply(has_gas=False)

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_nom", Add(Var("step_mw")))).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert list_step_keys_and_statuses(run) == [
        ("load", StepStatus.SUCCEEDED),
        ("check-gas", StepStatus.FAILED),
    ]
    error_type, message = _read_failure(run, "check-gas")
    assert error_type == "CheckFailedError"
    assert message is not None and "'gas'" in message
    assert len(Project.get("Demo").list_versions("short-of-supply")) == 1


def test_scale_and_set_change_static_values() -> None:
    _save_short_of_supply()

    run = get_finished_run(
        _build_raise_gas(("p_nom", Scale(2.0)), ("marginal_cost", Set(35.0))).run(
            project=RUN_PROJECT, base=_base()
        )
    )

    gas = (
        Project.get("Demo").get_network("short-of-supply").get_component_handle("Generator", "gas")
    )
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert (gas.find_value("p_nom"), gas.find_value("marginal_cost")) == (60.0, 35.0)


@pytest.mark.parametrize("changed", [Set(0.5), Add(0.1), Scale(2.0)], ids=["set", "add", "scale"])
def test_change_refuses_an_attribute_that_holds_a_time_series(changed: object) -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_max_pu", changed)).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    error_type, message = _read_failure(run, "raise")
    assert error_type == "AttributeHasSeriesError"
    assert message is not None and "'p_max_pu'" in message
    assert len(Project.get("Demo").list_versions("short-of-supply")) == 1


@pytest.mark.parametrize("changed", [Add(5.0), Scale(2.0)], ids=["add", "scale"])
def test_change_refuses_an_add_or_a_scale_of_an_unset_attribute(changed: object) -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = get_finished_run(
        _build_raise_gas(("marginal_cost", changed)).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    error_type, message = _read_failure(run, "raise")
    assert error_type == "UnsetAttributeError"
    assert message is not None and "'marginal_cost'" in message


def _save_with_a_limit_only_one_label_holds() -> None:
    """Gas holds a ``p_nom_max`` of 7 in the stochastic scenario "high" and none of its own."""
    Project.create("Demo")
    network = Network(name="short-of-supply", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = ("t0", "t1")
    network.dimensions = [
        NetworkDimension(
            name="scenario",
            labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
            data={"weight": (0.4, 0.6)},
        )
    ]
    network.add_component("Bus", "bus")
    network.add_component("Generator", "gas", bus="bus", p_nom=30.0)
    network.get_component_handle("Generator", "gas").set_member("p_nom_max", 7.0, scenario="high")
    network.save(title="v1")


def test_change_sets_an_attribute_that_only_a_member_holds() -> None:
    # Arrange
    _save_with_a_limit_only_one_label_holds()

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_nom_max", Set(5.0))).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    gas = (
        Project.get("Demo").get_network("short-of-supply").get_component_handle("Generator", "gas")
    )
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED, _read_failure(run, "raise")
    assert gas.find_value("p_nom_max", scenario="low") == 5.0
    assert gas.find_value("p_nom_max", scenario="high") == 7.0


@pytest.mark.parametrize("changed", [Add(5.0), Scale(2.0)], ids=["add", "scale"])
def test_change_refuses_an_add_or_a_scale_of_an_attribute_that_only_a_member_holds(
    changed: object,
) -> None:
    # Arrange
    _save_with_a_limit_only_one_label_holds()

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_nom_max", changed)).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    error_type, message = _read_failure(run, "raise")
    assert error_type == "UnsetAttributeError"
    assert message is not None and "'p_nom_max'" in message


@pytest.mark.parametrize("changed", [Add(5.0), Scale(2.0)], ids=["add", "scale"])
def test_change_refuses_an_add_or_a_scale_of_an_attribute_the_component_type_does_not_declare(
    changed: object,
) -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = get_finished_run(
        _build_raise_gas(("p_nomm", changed)).run(project=RUN_PROJECT, base=_base())
    )

    # Assert
    error_type, message = _read_failure(run, "raise")
    assert error_type == "ValueShapeError"
    assert message is not None and "p_nomm - is not an attribute of Generator" in message


def test_a_save_after_another_save_of_base_keeps_both_versions_and_current_stays_at_the_other() -> (
    None
):
    # Arrange
    first = _save_short_of_supply()
    workflow = (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("theirs", save_another_version, title="another writer's save")
        .add_step("raise", update_component, Output("theirs"), "Generator", "gas", p_nom=Add(20.0))
        .add_step("save", save, as_new_version_of=Var("base"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=_base()))

    # Assert
    project = Project.get("Demo")
    versions = project.list_versions("short-of-supply")
    theirs = next(version for version in versions if version.title == "another writer's save")
    saved = next(version for version in versions if version.authoring_step is not None)
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert len(versions) == 3
    assert saved.parent_version_id == first.version_id
    assert project.get_network_record("short-of-supply").version.version_id == theirs.version_id


def _build_save_as_new_network(project: str = "Branch") -> Workflow:
    return (
        Workflow("copy-out")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_network=NetworkRef(project=project, name="raised"))
    )


def test_save_as_a_new_network_writes_its_first_version_in_any_project() -> None:
    # Arrange
    _save_short_of_supply()
    Project.create("Branch")

    # Act
    run = get_finished_run(_build_save_as_new_network().run(project=RUN_PROJECT, base=_base()))

    # Assert
    created = Project.get("Branch").list_versions("raised")
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert [version.authoring_step for version in created] == [
        AuthoringStep(workflow_run_id=run.run_id, step_key="save")
    ]


def test_save_as_a_new_network_creates_an_absent_unassigned_project() -> None:
    # Arrange
    _save_short_of_supply()

    # Act
    run = get_finished_run(_build_save_as_new_network("").run(project=RUN_PROJECT, base=_base()))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert [record.key.name for record in Project.get("").list_network_records()] == ["raised"]


def test_save_as_a_new_network_refuses_a_name_that_another_writer_holds() -> None:
    # Arrange
    _save_short_of_supply()
    branch = Project.create("Branch")
    held = Network(name="raised", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    branch.save_network(held, title="theirs")

    # Act
    run = get_finished_run(_build_save_as_new_network().run(project=RUN_PROJECT, base=_base()))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _read_failure(run, "save")[0] == "NetworkAlreadyExistsError"
    assert len(branch.list_versions("raised")) == 1


@pytest.mark.parametrize(
    "targets",
    [
        {},
        {
            "as_new_version_of": Var("base"),
            "as_new_network": NetworkRef(project="Demo", name="raised"),
        },
    ],
    ids=["neither", "both"],
)
def test_save_takes_exactly_one_target(targets: dict[str, object]) -> None:
    # Arrange
    _save_short_of_supply()
    workflow = (
        Workflow("save-twice")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("save", save, **targets)
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=_base()))

    # Assert
    assert _read_failure(run, "save")[0] == "SaveTargetError"


def test_load_reads_the_version_that_the_default_of_a_network_variable_names() -> None:
    # Arrange
    first = _save_short_of_supply()
    project = Project.get("Demo")
    later = project.get_network("short-of-supply")
    later.remove_component("Generator", "gas")
    later.save(title="v2")
    pinned = _base().model_copy(update={"version_id": first.version_id})
    workflow = (
        Workflow("pinned-default")
        .add_network_variable("base", framework="pypsa", default=pinned)
        .add_step("load", load, Var("base"))
        .add_step(
            "check-gas",
            check_predicate,
            has_component=ComponentId(component_type="Generator", name="gas"),
        )
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert run.values["base"] == pinned


def test_load_refuses_a_network_ref_from_a_step_that_names_no_version() -> None:
    # Arrange
    _save_short_of_supply()
    workflow = (
        Workflow("unpinned")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("name", build_network_ref)
        .add_step("load-named", load, Output("name"))
    )

    # Act
    run = get_finished_run(workflow.run(project=RUN_PROJECT, base=_base()))

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _read_failure(run, "load-named") == (
        "UnpinnedNetworkError",
        "load names 'short-of-supply' with no version; give it a version, or pass it in a "
        "network variable, which a run pins when it starts",
    )


@pytest.mark.parametrize(
    "changed",
    [Add(True), Scale(False), Add(math.nan), Scale(math.inf), Add(10**400)],
    ids=["add-bool", "scale-bool", "add-nan", "scale-infinity", "add-an-int-too-large-for-a-float"],
)
def test_change_called_directly_refuses_an_operand_that_is_no_finite_number(
    changed: Add | Scale,
) -> None:
    # Arrange
    _save_short_of_supply()
    network = Project.get("Demo").get_network("short-of-supply")

    # Act and assert
    with pytest.raises(InvalidOperandError, match="holds no finite number"):
        update_component(network, "Generator", "gas", p_nom=changed)
