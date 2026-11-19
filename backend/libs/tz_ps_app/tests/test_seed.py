from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_app.__main__ import SEED_FOUND_NO_DEMO_DATA_EXIT_CODE, main
from tz_ps_app.seed import DEMO_PROJECT, DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK
from tz_ps_models import OBJECTIVE, FailureReason
from tz_ps_ports import SolverDependencies
from tz_ps_runner import JobStatus, SolverRegistry, SolveRun
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_conductor import Network, Project
from tz_ps_conductor import seed as conductor_seed
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.seed import MARKER_FILENAME

_TIMEOUT_SECONDS = 120.0
# 90x10 + 5x100, 50x10 + 45x100, 20x10 + 75x100: the cheap unit capped by its p_max_pu.
_DISPATCH_OBJECTIVE = 14100.0
# 23 hours of 60 MW and one of 100 MW, all of it from gas at 50 EUR/MWh.
_SHORT_OF_SUPPLY_OBJECTIVE = 74000.0
_FEASIBLE_GAS_MW = 110.0
_GAS_PRICE = 50.0


def _seed_afresh(monkeypatch: pytest.MonkeyPatch, root: Path) -> None:
    # Set before it is deleted, so the teardown also removes what configure_run writes.
    monkeypatch.setenv(ENV_VAR, "")
    monkeypatch.delenv(ENV_VAR)
    clear_dependencies()
    main(["seed", "--root", str(root)])


@pytest.fixture
def seeded_root(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    root = tmp_path / "root"
    _seed_afresh(monkeypatch, root)
    return root


def test_seeding_twice_leaves_one_project_with_both_networks(
    monkeypatch: pytest.MonkeyPatch, seeded_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    capsys.readouterr()

    _seed_afresh(monkeypatch, seeded_root)

    assert "already exists" in capsys.readouterr().out
    names = [project.name for project in Project.list_projects()]
    assert names == [DEMO_PROJECT]
    records = Project.get(DEMO_PROJECT).list_network_records()
    assert [record.key.name for record in records] == [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK]


def test_the_seed_records_that_it_ran(seeded_root: Path) -> None:
    assert (seeded_root / "state" / MARKER_FILENAME).is_file()


def test_the_seed_creates_the_demo_project_beside_a_project_of_the_persons_own(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    monkeypatch.setenv(ENV_VAR, "")
    monkeypatch.delenv(ENV_VAR)
    clear_dependencies()
    main(["seed", "--root", str(root)])
    Project.create("mine", "a project of my own")
    Project.get(DEMO_PROJECT).delete(cascade=True)

    # Act
    _seed_afresh(monkeypatch, root)

    # Assert
    assert sorted(project.name for project in Project.list_projects()) == [DEMO_PROJECT, "mine"]


def _refuse_to_save(*_args: object, **_kwargs: object) -> None:
    raise OSError("storage is unwritable")


def test_a_failed_network_save_leaves_no_demo_project_so_a_retry_writes_both(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    with monkeypatch.context() as failing:
        failing.setattr(Project, "save_network", _refuse_to_save)

        # Act
        with pytest.raises(OSError, match="storage is unwritable"):
            _seed_afresh(monkeypatch, root)

        # Assert
        assert DEMO_PROJECT not in [project.name for project in Project.list_projects()]

    _seed_afresh(monkeypatch, root)
    records = Project.get(DEMO_PROJECT).list_network_records()
    assert [record.key.name for record in records] == [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK]


def test_a_failed_network_save_leaves_an_existing_empty_demo_project_as_it_was(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    before = Project.create(DEMO_PROJECT, "a project of my own").record
    monkeypatch.setattr(Project, "save_network", _refuse_to_save)
    clear_dependencies()

    # Act
    main(["seed"])

    # Assert
    project = Project.get(DEMO_PROJECT)
    assert project.record == before
    assert project.list_network_records() == []


def test_a_marker_that_cannot_be_written_keeps_the_demo_project(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange: a marker under a regular file, so the directory it needs cannot be made.
    blocked = tmp_path / "a-file"
    blocked.write_text("")
    monkeypatch.setattr(conductor_seed, "_build_marker_path", lambda: blocked / MARKER_FILENAME)

    # Act
    _seed_afresh(monkeypatch, tmp_path / "root")

    # Assert
    records = Project.get(DEMO_PROJECT).list_network_records()
    assert [record.key.name for record in records] == [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK]


def test_the_seed_fails_and_says_so_when_no_package_announces_demo_data(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    monkeypatch.setattr(
        conductor_seed, "DEMO_DATA_ENTRY_POINT_GROUP", "tz_ps_conductor.no_such_demo_data"
    )

    # Act
    with pytest.raises(SystemExit) as exit_info:
        _seed_afresh(monkeypatch, tmp_path / "root")

    # Assert
    assert exit_info.value.code == SEED_FOUND_NO_DEMO_DATA_EXIT_CODE
    assert "No demo networks were built" in capsys.readouterr().err
    assert DEMO_PROJECT not in [project.name for project in Project.list_projects()]


@pytest.mark.parametrize("network", [DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK])
@pytest.mark.usefixtures("seeded_root")
def test_each_demo_network_validates(network: str) -> None:
    Project.get(DEMO_PROJECT).get_network(network).model.validate_values()


def _solve(network: Network, build_durable_runner: BuildDurableRunner) -> SolveRun:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.discover()
    run = network.solve(runner=build_durable_runner(solvers))
    run.runner.build_attempt_completion(run.run_id).future.result(timeout=_TIMEOUT_SECONDS)
    return run


@pytest.mark.usefixtures("seeded_root")
def test_the_dispatch_network_solves_to_its_known_objective(
    build_durable_runner: BuildDurableRunner,
) -> None:
    network = Project.get(DEMO_PROJECT).get_network(DISPATCH_NETWORK)

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.get_result().attribute(OBJECTIVE) == pytest.approx(_DISPATCH_OBJECTIVE)


@pytest.mark.usefixtures("seeded_root")
def test_the_short_of_supply_network_is_infeasible_as_it_is_seeded(
    build_durable_runner: BuildDurableRunner,
) -> None:
    network = Project.get(DEMO_PROJECT).get_network(SHORT_OF_SUPPLY_NETWORK)

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.FAILED
    outcome = run.find_outcome()
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INFEASIBLE


@pytest.mark.usefixtures("seeded_root")
def test_the_short_of_supply_network_solves_once_the_gas_is_raised(
    build_durable_runner: BuildDurableRunner,
) -> None:
    network = Project.get(DEMO_PROJECT).get_network(SHORT_OF_SUPPLY_NETWORK)
    network.add_or_replace_component(
        "Generator", "gas", bus="bus", p_nom=_FEASIBLE_GAS_MW, marginal_cost=_GAS_PRICE
    )
    network.save(title="raise the gas")

    run = _solve(network, build_durable_runner)

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.get_result().attribute(OBJECTIVE) == pytest.approx(_SHORT_OF_SUPPLY_OBJECTIVE)
