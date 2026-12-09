"""Tests for Network.get_results/has_results/list_versions/load_current_network: the version a
Network holds answers for itself, not for the network by name. Also build_frame and
objective, which read the results a network holds."""

from __future__ import annotations

import json
import math
import subprocess
import sys

import numpy as np
import pandas as pd
import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import ProjectNotFoundError, SolveResult, WarehouseKind
from tz_ps_models import (
    NetworkModel,
    NetworkStatus,
    RunAttempt,
    UnknownComponentTypeError,
    VersionInfo,
)
from tz_ps_pypsa.models import Generator

from tests.conftest import SolvedGenerators, TwiceSolvedNetwork
from tz_ps_conductor import NetworkNotSolvedError
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


@pytest.fixture(
    params=[WarehouseKind.GIT, WarehouseKind.NON_VERSIONED], ids=lambda kind: kind.value
)
def warehouse_kind(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> WarehouseKind:
    kind: WarehouseKind = request.param
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": kind.value}}))
    clear_dependencies()
    return kind


def _publish_a_solve_of(parent: VersionInfo) -> VersionInfo:
    return get_warehouse().networks.update(
        NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw").network_key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results of run-1",
        status=NetworkStatus.SUCCEEDED,
        parent_version_id=parent.version_id,
    )


@pytest.mark.usefixtures("acme_framework")
def test_the_network_a_solve_ran_against_answers_its_results(
    warehouse_kind: WarehouseKind,
) -> None:
    # Arrange
    project = Project.create("acme")
    held = Network(name="baseline", framework="acme-fw")
    saved = project.save_network(held, title="v1")
    solved = _publish_a_solve_of(saved)

    # Act
    results = held.get_results()

    # Assert
    assert held.has_results()
    assert results.version == solved.version_id
    assert results.model.status is NetworkStatus.SUCCEEDED


@pytest.mark.usefixtures("acme_framework")
def test_an_edit_saved_after_the_solve_leaves_no_results(warehouse_kind: WarehouseKind) -> None:
    # Arrange
    project = Project.create("acme")
    saved = project.save_network(Network(name="baseline", framework="acme-fw"), title="v1")
    _publish_a_solve_of(saved)
    edited = project.get_network("baseline")
    edited.description = "an edit after the solve"
    edited.save(title="an edit after the solve")

    # Act / Assert
    assert not edited.has_results()
    with pytest.raises(NetworkNotSolvedError):
        edited.get_results()


@pytest.mark.usefixtures("acme_framework")
def test_on_git_a_version_before_a_hand_save_does_not_answer_the_solve_after_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": "GIT"}}))
    clear_dependencies()
    project = Project.create("acme")
    held = Network(name="baseline", framework="acme-fw")
    project.save_network(held, title="v1")
    hand_saved = project.get_network("baseline")
    hand_saved.description = "a hand save off v1"
    _publish_a_solve_of(hand_saved.save(title="v2"))

    # Act / Assert
    assert not held.has_results()
    with pytest.raises(NetworkNotSolvedError):
        held.get_results()


def test_results_are_the_solve_of_the_version_held(
    twice_solved_project: TwiceSolvedNetwork,
) -> None:
    """Two solves, so answering for the network rather than for the version held is a
    different version: the held one was solved first, and a later solve came after."""
    # Arrange
    held = twice_solved_project.project.get_network(
        "baseline", version_id=twice_solved_project.v1.version_id
    )

    # Act
    results = held.get_results()

    # Assert
    assert results.version_info is not None
    assert results.version_info.version_id == twice_solved_project.v2.version_id


def test_a_loaded_network_is_its_own_results_once_the_solve_advanced_current(
    solved_project: Project,
) -> None:
    # Arrange
    loaded = solved_project.get_network("baseline")

    # Act / Assert
    assert loaded.version_info is not None
    assert loaded.version_info.authoring_run_id is not None
    assert loaded.get_results().version == loaded.version


def test_results_are_refused_once_the_input_has_moved(solved_project: Project) -> None:
    # Arrange
    edited = solved_project.get_network("baseline")
    edited.description = "an edit after the solve"
    edited.save(title="an edit after the solve")

    # Act / Assert
    assert not edited.has_results()
    with pytest.raises(NetworkNotSolvedError):
        edited.get_results()
    # the network still has results; this version does not
    assert solved_project.has_results("baseline")


@pytest.mark.usefixtures("acme_framework")
def test_an_unsaved_network_has_no_results() -> None:
    # Arrange
    project = Project.create("acme")
    network = Network("baseline", "acme-fw")
    network.project = project

    # Act / Assert
    assert not network.has_results()
    with pytest.raises(NetworkNotSolvedError, match="never been saved"):
        network.get_results()


def test_get_latest_follows_the_solve_forward(solved_project: Project) -> None:
    # Arrange
    saved = solved_project.list_versions("baseline", solved=False)[-1]
    held = solved_project.get_network("baseline", version_id=saved.version_id)

    # Act
    latest = held.load_current_network()

    # Assert
    assert latest.version != held.version
    assert latest.version_info is not None
    assert latest.version_info.authoring_run_id is not None


@pytest.mark.usefixtures("acme_framework")
def test_an_unsaved_network_answers_before_its_project_is_resolved() -> None:
    # Arrange
    network = Network("baseline", "acme-fw")
    network.project_name = "never-created"

    # Act / Assert
    assert not network.has_results()
    with pytest.raises(NetworkNotSolvedError, match="never been saved"):
        network.get_results()


def test_a_saved_network_renamed_to_an_unknown_project_refuses_both_ways(
    solved_project: Project,
) -> None:
    # Arrange
    loaded = solved_project.get_network("baseline")
    loaded.project_name = "never-created"

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        loaded.has_results()
    with pytest.raises(ProjectNotFoundError):
        loaded.get_results()


def _read_results(solved_generators: SolvedGenerators, **kwargs: object) -> Network:
    return solved_generators(**kwargs).get_network("baseline").get_results()


def _build_in_memory_generators() -> Network:
    network = Network(name="hand", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.add_component("Bus", "b0")
    return network


def test_a_frame_has_a_row_per_component_indexed_by_name(
    solved_generators: SolvedGenerators,
) -> None:
    frame = _read_results(solved_generators).build_frame("Generator")

    assert isinstance(frame, pd.DataFrame)
    assert list(frame.index) == ["gas", "wind"]
    assert frame.loc["gas", "p_nom_opt"] == 100.0
    assert frame.loc["wind", "p_nom_opt"] == 150.0
    assert "name" not in frame.columns
    assert "component_type" not in frame.columns


def test_a_frame_puts_inputs_beside_outputs(solved_generators: SolvedGenerators) -> None:
    frame = _read_results(solved_generators).build_frame("Generator")

    assert frame.loc["gas", "p_nom"] == 100.0
    assert frame.loc["gas", "p_nom_opt"] == 100.0
    assert frame.loc["gas", "marginal_cost"] == 50.0
    assert frame.loc["gas", "bus"] == "b0"
    assert frame.loc["wind", "bus"] == "b0"
    assert frame.loc["wind", "p_nom_extendable"] is True
    assert frame.isna().at["wind", "marginal_cost"]


@pytest.mark.parametrize("component_type", ["generator", " Generator ", Generator])
def test_a_frame_is_the_same_for_each_way_of_naming_the_type(
    solved_generators: SolvedGenerators, component_type: str | type[Generator]
) -> None:
    results = _read_results(solved_generators)

    pd.testing.assert_frame_equal(
        results.build_frame(component_type), results.build_frame("Generator")
    )


def test_a_type_with_no_components_gives_an_empty_frame(
    solved_generators: SolvedGenerators,
) -> None:
    frame = _read_results(solved_generators).build_frame("StorageUnit")

    assert isinstance(frame, pd.DataFrame)
    assert frame.shape == (0, 0)


@pytest.mark.parametrize("name", ["Nosuch", "Generators"])
def test_an_unknown_component_type_is_refused(
    solved_generators: SolvedGenerators, name: str
) -> None:
    results = _read_results(solved_generators)

    with pytest.raises(UnknownComponentTypeError, match=name):
        results.build_frame(name)


def test_a_series_attribute_in_a_frame(solved_generators: SolvedGenerators) -> None:
    frame = _read_results(solved_generators).build_frame("Generator")

    assert list(frame.index) == ["gas", "wind"]
    assert frame.loc["wind", "p_nom_opt"] == 150.0
    held = frame.loc["wind", "p_max_pu"]
    assert isinstance(held, np.ndarray)
    assert not held.flags.writeable
    assert held.tolist() == [0.3, 0.7]
    assert frame.loc["gas", "p_max_pu"] == 0.9


def test_a_network_never_solved_gives_a_frame_of_its_inputs() -> None:
    network = _build_in_memory_generators()
    network.add_component("Generator", "gas", bus="b0", p_nom=100.0)

    frame = network.build_frame("Generator")

    assert list(frame.index) == ["gas"]
    assert frame.loc["gas", "p_nom"] == 100.0
    assert "p_nom_opt" not in frame.columns


def test_a_results_network_on_an_unregistered_framework_gives_a_frame(
    solved_generators: SolvedGenerators,
) -> None:
    results = _read_results(solved_generators, framework="acme-fw")

    frame = results.build_frame("Generator")

    assert list(frame.index) == ["gas"]
    assert frame.loc["gas", "p_nom"] == 100.0
    assert "p_nom_opt" not in frame.columns
    assert results.build_frame("Nosuch").shape == (0, 0)


def test_a_component_holding_no_attributes_keeps_its_row() -> None:
    network = _build_in_memory_generators()
    network.add_component("Bus", "b1", v_nom=400.0)

    frame = network.build_frame("Bus")

    assert list(frame.index) == ["b0", "b1"]
    assert frame.isna().at["b0", "v_nom"]


def test_a_curve_sits_in_its_cell() -> None:
    network = _build_in_memory_generators()
    network.add_component("Generator", "gas", bus="b0", p_nom=100.0)
    network.add_component("Generator", "wind", bus="b0")
    network.get_component_handle("Generator", "wind").set_curve(
        capital_cost={0.0: 0.0, 500.0: 400.0}
    )

    frame = network.build_frame("Generator")

    assert frame.loc["wind", "capital_cost"] == {0.0: 0.0, 500.0: 400.0}
    assert frame.isna().at["gas", "capital_cost"]


def test_an_unmapped_value_appears_as_a_column() -> None:
    network = _build_in_memory_generators()
    network.add_component(Generator(name="gas", bus="b0", unmapped={"planning_zone": "north"}))
    network.add_component("Generator", "wind", bus="b0")

    frame = network.build_frame("Generator")

    assert frame.loc["gas", "planning_zone"] == "north"
    assert frame.isna().at["wind", "planning_zone"]
    assert "unmapped" not in frame.columns


def test_a_declared_value_wins_over_an_unmapped_one() -> None:
    network = _build_in_memory_generators()
    network.add_component(Generator(name="gas", bus="b0", p_nom=100.0, unmapped={"p_nom": 5.0}))

    frame = network.build_frame("Generator")

    assert frame.loc["gas", "p_nom"] == 100.0


def test_a_frame_is_a_new_table(solved_generators: SolvedGenerators) -> None:
    results = _read_results(solved_generators)
    frame = results.build_frame("Generator")

    frame.loc["gas", "p_nom"] = 999.0

    assert results.build_frame("Generator").loc["gas", "p_nom"] == 100.0
    gas = results.find_component("Generator", "gas")
    assert isinstance(gas, Generator)
    assert gas.p_nom == 100.0


def test_importing_the_conductor_does_not_load_pandas() -> None:
    # A child process, because this module has already imported pandas.
    result = subprocess.run(
        [sys.executable, "-c", "import sys, tz_ps_conductor; print('pandas' in sys.modules)"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "False"


def test_the_objective_is_the_one_the_solve_recorded(
    solved_generators: SolvedGenerators,
) -> None:
    project = solved_generators()

    assert project.get_network("baseline").get_results().objective == 1500.0
    assert project.get_network("baseline").objective == 1500.0


def test_the_objective_holds_the_fixed_cost_the_solve_kept_apart(
    solved_generators: SolvedGenerators,
) -> None:
    """A PyPSA solve reports the capital cost of the capacity an extendable component
    already holds apart from the objective, and a reader answers the whole cost."""
    results = _read_results(
        solved_generators,
        metadata={"objective": 1500.0, "objective_constant": 200.0, "solve_time": 0.25},
    )

    assert results.objective == 1700.0


def test_an_objective_of_zero_is_answered(solved_generators: SolvedGenerators) -> None:
    results = _read_results(solved_generators, metadata={"objective": 0.0, "solve_time": 0.25})

    assert results.objective == 0.0


def _write_failed_version(project: Project) -> None:
    v1 = next(v for v in project.list_versions("baseline") if v.title == "v1")
    failed = NetworkModel(
        project_name="acme", name="baseline", framework_name="pypsa", status=NetworkStatus.FAILED
    )
    get_warehouse().networks.update(
        failed.network_key,
        SolveResult(RunAttempt(run_id="run-2", attempt_id="job-2")),
        "run-2 failed",
        status=failed.status,
        parent_version_id=v1.version_id,
    )


@pytest.mark.parametrize(
    ("holder", "status"),
    [("unsaved", "unsaved"), ("hand-saved v1", "not_run"), ("a failed run's version", "failed")],
)
def test_a_network_that_holds_no_solve_refuses_the_objective(
    solved_generators: SolvedGenerators, holder: str, status: str
) -> None:
    project = solved_generators()
    if holder == "unsaved":
        network = Network(name="baseline", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    elif holder == "hand-saved v1":
        v1 = next(v for v in project.list_versions("baseline") if v.title == "v1")
        network = project.get_network("baseline", version_id=v1.version_id)
    else:
        _write_failed_version(project)
        failed = next(v for v in project.list_versions("baseline") if v.title == "run-2 failed")
        network = project.get_network("baseline", version_id=failed.version_id)

    with pytest.raises(NetworkNotSolvedError, match=rf"'baseline'.*\(status {status}\)"):
        _ = network.objective


def test_an_edit_drops_the_objective_and_the_outputs(
    solved_generators: SolvedGenerators,
) -> None:
    results = _read_results(solved_generators)

    results.add_component("Bus", "b1")

    with pytest.raises(NetworkNotSolvedError):
        _ = results.objective
    frame = results.build_frame("Generator")
    assert "p_nom_opt" not in frame.columns
    assert frame.loc["gas", "p_nom"] == 100.0


def test_a_results_network_on_an_unregistered_framework_answers_its_objective(
    solved_generators: SolvedGenerators,
) -> None:
    assert _read_results(solved_generators, framework="acme-fw").objective == 1500.0


def test_a_solved_network_with_no_objective_recorded(solved_project: Project) -> None:
    objective = solved_project.get_network("baseline").get_results().objective

    assert type(objective) is float
    assert math.isnan(objective)


@pytest.mark.parametrize("copy", ["saved again unedited", "parsed from a dump"])
def test_a_succeeded_network_answers_its_objective_without_get_results(
    solved_generators: SolvedGenerators, copy: str
) -> None:
    project = solved_generators()
    results = project.get_network("baseline").get_results()
    if copy == "saved again unedited":
        project.save_network(results, title="again")
        network = project.get_network("baseline")
    else:
        network = Network.parse_model(results.model.model_dump())

    assert network.objective == 1500.0


@pytest.mark.parametrize(
    ("stored", "answer"),
    [
        (math.inf, math.inf),
        (-math.inf, -math.inf),
        (math.nan, math.nan),
        ("Infinity", math.inf),
        ("NaN", math.nan),
    ],
)
def test_a_non_finite_objective_answers_a_float(
    solved_generators: SolvedGenerators, stored: object, answer: float
) -> None:
    results = _read_results(solved_generators, metadata={"objective": stored})

    assert type(results.objective) is float
    assert repr(results.objective) == repr(answer)


@pytest.mark.parametrize("stored", [math.inf, -math.inf, math.nan])
def test_a_non_finite_objective_survives_a_save_and_a_reload(stored: float) -> None:
    network = _build_in_memory_generators()
    network.model.status = NetworkStatus.SUCCEEDED
    network.model.metadata = {"objective": stored}
    project = Project.create("acme")

    project.save_network(network, title="by hand")

    assert repr(project.get_network("hand").objective) == repr(stored)
