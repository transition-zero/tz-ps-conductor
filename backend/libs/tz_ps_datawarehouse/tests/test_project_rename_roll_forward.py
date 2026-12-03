"""A project rename stopped at any step keeps an edit made under whichever name held the network."""

from __future__ import annotations

import os
from collections.abc import Callable
from functools import partial
from pathlib import Path

import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _json_rename, _paths
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import (
    has_json_project,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_dashboard_warehouse import (
    JsonDashboardWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectNotFoundError,
    WorkflowAlreadyExistsError,
    WorkflowNotFoundError,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    Dashboard,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    TextCard,
    WorkflowKey,
    WorkflowSave,
)

OLD = NetworkKey(project="acme", name="baseline")
NEW = NetworkKey(project="zenith", name="baseline")
EDIT = ComponentKey(name="edit", component_type="Bus")
VALUES = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _network(key: NetworkKey, *, edited: bool = False) -> NetworkModel:
    """Its series is long enough to go to a partition."""
    network = NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(len(VALUES)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=VALUES), check_capability=False)
    if edited:
        network.add_or_replace(ComponentModel(name=EDIT.name, component_type=EDIT.component_type))
    return network


def _stop(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


def _stop_replacing(patch: pytest.MonkeyPatch, is_the_step: Callable[[Path, Path], bool]) -> None:
    """As Windows refuses a rename while another process holds the file open."""
    replace = os.replace

    def replace_unless_the_step(source: str | Path, target: str | Path) -> None:
        if is_the_step(Path(source), Path(target)):
            raise PermissionError("another process holds the file open")
        replace(source, target)

    patch.setattr(os, "replace", replace_unless_the_step)


def _stop_moving_the_series(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    _stop_replacing(
        patch, lambda source, target: source.parent == old_record.parent and source.is_dir()
    )


def _stop_rewriting_the_document(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    _stop_replacing(patch, lambda source, target: target == old_record)


def _stop_moving_the_document(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    _stop_replacing(patch, lambda source, target: source == old_record)
    unlink = Path.unlink

    def unlink_unless_the_old_document(path: Path, missing_ok: bool = False) -> None:
        if path == old_record:
            raise PermissionError("another process holds the file open")
        unlink(path, missing_ok=missing_ok)

    patch.setattr(Path, "unlink", unlink_unless_the_old_document)


def _stop_writing_the_alias(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    patch.setattr(_json_rename, "add_alias", _stop)


def _stop_clearing_the_intent(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    patch.setattr(_json_rename, "clear_intent", _stop)


_STOPS = [
    _stop_moving_the_series,
    _stop_rewriting_the_document,
    _stop_moving_the_document,
    _stop_writing_the_alias,
    _stop_clearing_the_intent,
]


def _open(root: Path) -> tuple[JsonProjectWarehouse, JsonNetworkWarehouse]:
    networks = JsonNetworkWarehouse(root)
    return JsonProjectWarehouse(root, networks), networks


@pytest.mark.parametrize("stop", _STOPS)
def test_an_edit_made_while_a_stopped_project_rename_is_pending_is_kept_by_the_roll_forward(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stop: Callable[[pytest.MonkeyPatch, Path], None],
) -> None:
    # Arrange
    projects, networks = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    with monkeypatch.context() as patch:
        stop(patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name))
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    assert [networks.exists(OLD), networks.exists(NEW)].count(True) == 1
    held = NEW if networks.exists(NEW) else OLD
    networks.update(held, _network(held, edited=True), "an edit")

    # Act
    projects, networks = _open(tmp_path)

    # Assert
    assert networks.list() == [NEW]
    found = networks.get_version(NEW).network
    assert found.find_component(EDIT) is not None
    assert found.project_name == NEW.project
    assert _json_rename.list_intents(tmp_path) == []
    assert [alias.new_name for alias in projects.list_aliases()] == [NEW.project]


@pytest.mark.parametrize("stop", _STOPS)
def test_the_dashboards_of_a_stopped_project_rename_answer_under_the_new_name_once_it_is_finished(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stop: Callable[[pytest.MonkeyPatch, Path], None],
) -> None:
    # Arrange
    projects, networks = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    seed = (
        Dashboard(
            id="default",
            name="Overview",
            is_default=True,
            needs_results=False,
            revision="first",
            cards=(TextCard(id="note", kind="text", cols=6, rows=2, heading="", note=""),),
        ),
    )
    JsonDashboardWarehouse(tmp_path, networks).save(OLD, lambda held: held, seed=seed)
    with monkeypatch.context() as patch:
        stop(patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name))
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)

    # Act
    projects, networks = _open(tmp_path)

    # Assert
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    assert (dashboards.find(NEW), dashboards.find(OLD)) == (seed, None)


def test_a_dashboard_save_under_the_old_project_finishes_the_stopped_rename_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    projects, networks = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    seed = (
        Dashboard(
            id="default",
            name="Overview",
            is_default=True,
            needs_results=False,
            revision="first",
            cards=(),
        ),
    )
    dashboards = JsonDashboardWarehouse(tmp_path, networks)
    dashboards.save(OLD, lambda held: held, seed=seed)
    with monkeypatch.context() as patch:
        _stop_rewriting_the_document(
            patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
        )
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    other = (seed[0].model_copy(update={"name": "Other", "revision": "other"}),)

    # Act
    with pytest.raises(NetworkNotFoundError):
        dashboards.save(OLD, lambda held: held, seed=other)

    # Assert
    assert (dashboards.find(NEW), dashboards.find(OLD)) == (seed, None)
    assert _json_rename.list_intents(tmp_path) == []


def test_an_intent_finished_between_listing_and_reading_is_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    projects, networks = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    with monkeypatch.context() as patch:
        patch.setattr(_json_rename, "move_network", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    list_paths = _paths.list_rename_intent_paths

    def list_then_finish(root: Path) -> list[Path]:
        listed = list(list_paths(root))
        for path in listed:
            path.unlink()
        return listed

    monkeypatch.setattr(_json_rename, "list_rename_intent_paths", list_then_finish)

    # Act
    intents = _json_rename.list_intents(tmp_path)

    # Assert
    assert intents == []


def _open_workflows(root: Path) -> JsonWorkflowWarehouse:
    return JsonWorkflowWarehouse(
        root,
        partial(has_json_project, root),
        JsonNetworkWarehouse(root).rename_every_pending_project,
    )


def _save(key: WorkflowKey, code: str, title: str) -> WorkflowSave:
    return WorkflowSave(key=key, code=code, title=title)


def test_a_version_saved_while_a_stopped_project_rename_is_pending_survives_the_roll_forward(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The move writes the destination and then deletes the source. A stop between the two
    leaves both, and the save that follows lands on the destination; the roll-forward must
    not put the source's older document back over it."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    new_key = WorkflowKey(NEW.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    # Through a warehouse that finishes no rename, or the save would finish this one and
    # leave the reopen nothing to roll forward.
    pending = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )
    first = pending.get(new_key)
    pending.save(
        _save(new_key, "# second\n", "Second"), expected_version_id=first.version.version_id
    )
    assert _json_rename.list_intents(tmp_path) != []

    # Act
    _open(tmp_path)

    # Assert
    assert [version.title for version in workflows.list_versions(new_key)] == ["First", "Second"]
    assert _json_rename.list_intents(tmp_path) == []


def test_a_save_under_the_old_project_name_while_a_rename_is_pending_loses_no_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The move writes the destination and then deletes the source. A stop between the two
    leaves both, so a save under the old name would append to the document that the
    roll-forward deletes. The save finishes the rename first, and then finds no source."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    new_key = WorkflowKey(NEW.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    first = workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)

    # Act
    with pytest.raises(WorkflowNotFoundError):
        workflows.save(
            _save(old_key, "# second\n", "Second"),
            expected_version_id=first.version.version_id,
        )

    # Assert
    assert [version.title for version in workflows.list_versions(new_key)] == ["First"]
    assert _json_rename.list_intents(tmp_path) == []


def test_a_save_that_overtakes_the_roll_forward_appends_to_no_source_document(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The roll-forward runs before the record lock, so a rename that stops in between is
    not seen by it. A save that appended to the source under that lock would lose its
    version: the roll-forward finds the destination there, skips the copy, and deletes the
    source. The check under the lock refuses the save instead."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    first = workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    # A finisher that does nothing is what a roll-forward overtaken by a stop leaves
    # behind: the intent is still pending when the save takes the record lock.
    overtaken = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )
    assert _json_rename.list_intents(tmp_path) != []

    # Act
    with pytest.raises(WorkflowNotFoundError):
        overtaken.save(
            _save(old_key, "# second\n", "Second"),
            expected_version_id=first.version.version_id,
        )

    # Assert
    _open(tmp_path)
    new_key = WorkflowKey(NEW.project, "raise-gas")
    assert [version.title for version in workflows.list_versions(new_key)] == ["First"]


def test_a_restore_that_overtakes_the_roll_forward_appends_to_no_source_document(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``restore_version`` appends a version as ``save`` does, so it takes the same lock."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    first = workflows.add(_save(old_key, "# first\n", "First"))
    second = workflows.save(
        _save(old_key, "# second\n", "Second"), expected_version_id=first.version.version_id
    )
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    overtaken = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )

    # Act
    with pytest.raises(WorkflowNotFoundError):
        overtaken.restore_version(
            old_key, first.version.version_id, expected_version_id=second.version.version_id
        )

    # Assert
    _open(tmp_path)
    new_key = WorkflowKey(NEW.project, "raise-gas")
    assert [version.title for version in workflows.list_versions(new_key)] == ["First", "Second"]


def test_an_add_that_overtakes_the_roll_forward_writes_no_source_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An add under the old project name would write a record the roll-forward deletes with
    the source, so an acknowledged add would be lost. The check under the project lock
    refuses it instead, with the error the old name gets once the move is finished."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    overtaken = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )

    # Act
    with pytest.raises(ProjectNotFoundError):
        overtaken.add(_save(WorkflowKey(OLD.project, "raise-coal"), "# coal\n", "Coal"))

    # Assert
    _open(tmp_path)
    assert [record.key.name for record in workflows.list(OLD.project)] == []
    assert [record.key.name for record in workflows.list(NEW.project)] == ["raise-gas"]


def test_a_rename_that_overtakes_the_roll_forward_moves_no_source_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A workflow rename under the old project name moves the source record, which the
    roll-forward then deletes under its new name."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    first = workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    overtaken = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )

    # Act
    with pytest.raises(WorkflowNotFoundError):
        overtaken.rename(old_key, "lower-gas", expected_version_id=first.version.version_id)

    # Assert
    _open(tmp_path)
    assert [record.key.name for record in workflows.list(NEW.project)] == ["raise-gas"]


def test_a_project_rename_is_refused_whole_when_a_workflow_cannot_be_read(
    tmp_path: Path,
) -> None:
    """The rename reads every workflow and every module it must copy before it writes its
    intent. Without that read the intent stays, with the networks moved and the project
    record not, and every later build of a warehouse on this root raises where it tries to
    finish it, so no call can clear it."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, networks = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    networks.add(_network(OLD), "create network")
    workflows = _open_workflows(tmp_path)
    record = workflows.add(_save(old_key, "# first\n", "First"))
    _paths.build_workflow_version_code_path(
        tmp_path, OLD.project, old_key.name, record.version.code_hash
    ).write_text("# written over\n", encoding="utf-8")

    # Act
    with pytest.raises(CorruptRecordError):
        projects.rename(OLD.project, NEW.project)

    # Assert
    assert _json_rename.list_intents(tmp_path) == []
    assert (projects.exists(OLD.project), projects.exists(NEW.project)) == (True, False)
    assert [key.name for key in networks.list(OLD.project)] == [OLD.name]
    # A build of the warehouse still works, because there is no intent to finish.
    _open(tmp_path)


def test_a_delete_that_overtakes_the_roll_forward_removes_no_source_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A delete takes the project lock before its record lock, as every workflow write
    does, and refuses under it while a rename of the project is pending. Without that the
    delete could remove the record the rename is moving, and the roll-forward would then
    raise with the networks already moved."""
    # Arrange
    old_key = WorkflowKey(OLD.project, "raise-gas")
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    workflows = _open_workflows(tmp_path)
    workflows.add(_save(old_key, "# first\n", "First"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)
    overtaken = JsonWorkflowWarehouse(
        tmp_path, partial(has_json_project, tmp_path), lambda project: None
    )

    # Act
    with pytest.raises(WorkflowNotFoundError):
        overtaken.delete(old_key)

    # Assert
    _open(tmp_path)
    assert [record.key.name for record in workflows.list(NEW.project)] == ["raise-gas"]


def test_a_move_onto_another_workflows_record_keeps_both_histories(tmp_path: Path) -> None:
    """Two renames onto one project name: the first stopped after it moved its workflow
    and before it wrote the project record, so the second finds a destination document that
    is not its own copy. Deleting the source there would lose a history nothing else
    holds."""
    # Arrange
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    projects.create(ProjectModel(name="other"))
    workflows = _open_workflows(tmp_path)
    workflows.add(_save(WorkflowKey(OLD.project, "plan"), "# acme\n", "Acme"))
    workflows.add(_save(WorkflowKey("other", "plan"), "# other\n", "Other"))

    # Act
    with pytest.raises(WorkflowAlreadyExistsError):
        workflows.update_project(WorkflowKey("other", "plan"), OLD.project)

    # Assert
    assert workflows.read_code(WorkflowKey("other", "plan")) == "# other\n"
    assert workflows.read_code(WorkflowKey(OLD.project, "plan")) == "# acme\n"


def test_a_rename_onto_a_name_a_stopped_rename_is_moving_to_finishes_that_one_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``acme -> zenith`` stopped before it wrote zenith's own project record, so that
    record is not there to refuse ``other -> zenith``. The check under both project locks
    catches the intent that the pre-lock roll-forward missed, and the retry finishes it, so
    the second rename is refused rather than moving its records onto acme's."""
    # Arrange
    projects, _ = _open(tmp_path)
    projects.create(ProjectModel(name=OLD.project))
    projects.create(ProjectModel(name="other"))
    workflows = _open_workflows(tmp_path)
    workflows.add(_save(WorkflowKey(OLD.project, "plan"), "# acme\n", "Acme"))
    workflows.add(_save(WorkflowKey("other", "plan"), "# other\n", "Other"))
    with monkeypatch.context() as patch:
        patch.setattr(JsonWorkflowWarehouse, "_delete_record", _stop)
        with pytest.raises(OSError):
            projects.rename(OLD.project, NEW.project)

    # Act: the pre-lock roll-forward misses the intent, as it does when the second rename
    # passes it before the first rename writes one.
    with monkeypatch.context() as patch:
        _skip_the_first_roll_forward(patch)
        with pytest.raises(ProjectAlreadyExistsError):
            projects.rename("other", NEW.project)

    # Assert
    assert workflows.read_code(WorkflowKey("other", "plan")) == "# other\n"
    assert workflows.read_code(WorkflowKey(NEW.project, "plan")) == "# acme\n"


def _skip_the_first_roll_forward(patch: pytest.MonkeyPatch) -> None:
    """The retry's own call must run, or the loop under the lock would never make
    progress."""
    finish = JsonProjectWarehouse._finish_every_pending_rename
    calls: list[tuple[str, ...]] = []

    def finish_after_the_first(warehouse: JsonProjectWarehouse, *names: str) -> None:
        calls.append(names)
        if len(calls) > 1:
            finish(warehouse, *names)

    patch.setattr(JsonProjectWarehouse, "_finish_every_pending_rename", finish_after_the_first)
