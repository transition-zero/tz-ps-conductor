from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_app.__main__ import main
from tz_ps_app.seed import SAMPLE_NETWORK, SAMPLE_PROJECT
from tz_ps_models import OBJECTIVE
from tz_ps_ports import SolverDependencies
from tz_ps_runner import JobStatus, SolverRegistry
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_composer import Project
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies

_TIMEOUT_SECONDS = 120.0
# 90x10 + 5x100, 50x10 + 45x100, 20x10 + 75x100: the cheap unit capped by its p_max_pu.
_OBJECTIVE = 14100.0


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


def test_seeding_twice_leaves_one_project_with_one_network(
    monkeypatch: pytest.MonkeyPatch, seeded_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    capsys.readouterr()

    _seed_afresh(monkeypatch, seeded_root)

    assert "already exists" in capsys.readouterr().out
    names = [project.name for project in Project.list_projects() if not project.is_reserved]
    assert names == [SAMPLE_PROJECT]
    records = Project.get_project(SAMPLE_PROJECT).list_network_records()
    assert [record.key.name for record in records] == [SAMPLE_NETWORK]


def _refuse_to_save(*_args: object, **_kwargs: object) -> None:
    raise OSError("storage is unwritable")


def test_a_failed_network_save_leaves_no_sample_project_so_a_retry_installs_both(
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
        assert SAMPLE_PROJECT not in [project.name for project in Project.list_projects()]

    _seed_afresh(monkeypatch, root)
    records = Project.get_project(SAMPLE_PROJECT).list_network_records()
    assert [record.key.name for record in records] == [SAMPLE_NETWORK]


def test_a_failed_network_save_leaves_an_existing_empty_sample_project_as_it_was(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.delenv(ENV_VAR, raising=False)
    clear_dependencies()
    before = Project.create_project(SAMPLE_PROJECT, "a project of my own").record
    monkeypatch.setattr(Project, "save_network", _refuse_to_save)
    clear_dependencies()

    # Act
    main(["seed"])

    # Assert
    project = Project.get_project(SAMPLE_PROJECT)
    assert project.record == before
    assert project.list_network_records() == []


@pytest.mark.usefixtures("seeded_root")
def test_the_sample_network_validates() -> None:
    network = Project.get_project(SAMPLE_PROJECT).get_network(SAMPLE_NETWORK)

    network.model.validate_values()


@pytest.mark.usefixtures("seeded_root")
def test_the_sample_network_solves_to_its_known_objective(
    build_durable_runner: BuildDurableRunner,
) -> None:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.discover()
    network = Project.get_project(SAMPLE_PROJECT).get_network(SAMPLE_NETWORK)

    run = network.solve(runner=build_durable_runner(solvers))
    run.runner.build_attempt_completion(run.run_id).future.result(timeout=_TIMEOUT_SECONDS)

    assert run.get_status() is JobStatus.SUCCEEDED
    assert run.get_result().attribute(OBJECTIVE) == pytest.approx(_OBJECTIVE)
