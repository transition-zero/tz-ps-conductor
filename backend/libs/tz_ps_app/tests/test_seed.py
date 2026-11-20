from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_app.__main__ import SEED_FOUND_NO_DEMO_DATA_EXIT_CODE, main
from tz_ps_demo_data import DEMO_PROJECT, DISPATCH_NETWORK, SHORT_OF_SUPPLY_NETWORK

from tz_ps_conductor import Project
from tz_ps_conductor import seed as conductor_seed
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.seed import MARKER_FILENAME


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
