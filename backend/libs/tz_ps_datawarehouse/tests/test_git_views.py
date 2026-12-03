from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError, NetworkNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_rename,
    _json_rename,
    git_json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_views_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_view_warehouse import (
    JsonViewWarehouse,
)
from tz_ps_models import (
    Formula,
    NetworkKey,
    NetworkModel,
    ProjectModel,
    TablePanel,
    TextPanel,
    View,
)

_KEY = NetworkKey(project="acme", name="baseline")
_SEED = (
    View(
        id="default",
        name="Overview",
        is_default=True,
        needs_results=False,
        revision="first",
        panels=(TextPanel(id="note", kind="text", cols=6, rows=2, heading="Heading", note=""),),
    ),
)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def test_a_save_moves_no_ref_and_writes_no_object(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(tmp_path, networks)
    before = (_git.list_refs(tmp_path, "refs/"), _count_git_objects(tmp_path))

    # Act
    views.save(_KEY, lambda held: held, seed=_SEED)

    # Assert
    assert views.find(_KEY) == _SEED
    assert (_git.list_refs(tmp_path, "refs/"), _count_git_objects(tmp_path)) == before


def test_a_delete_removes_the_views_of_a_network_whose_mirror_record_is_gone(
    tmp_path: Path,
) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    network = NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa")
    networks.add(network, "create")
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    build_network_record_path(tmp_path, _KEY.project, _KEY.name).unlink()

    # Act
    networks.delete(_KEY)

    # Assert
    networks.add(network, "create again")
    assert views.find(_KEY) is None


@pytest.mark.parametrize(
    "stored",
    ["{", "[]", '{"views": [{"id": "default"}]}'],
    ids=["cut-short", "a-list", "half"],
)
def test_views_that_cannot_be_read_are_a_corrupt_record(tmp_path: Path, stored: str) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(tmp_path, networks)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    build_views_path(record).write_text(stored, encoding="utf-8")

    # Act / Assert
    with pytest.raises(CorruptRecordError):
        views.find(_KEY)
    with pytest.raises(CorruptRecordError):
        views.save(_KEY, lambda held: held, seed=_SEED)
    assert build_views_path(record).read_text(encoding="utf-8") == stored


def test_a_view_stored_before_needs_results_existed_reads_it_as_false(
    tmp_path: Path,
) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    path = build_views_path(build_network_record_path(tmp_path, _KEY.project, _KEY.name))
    document = json.loads(path.read_text(encoding="utf-8"))
    for stored in document["views"]:
        del stored["needs_results"]
    path.write_text(json.dumps(document), encoding="utf-8")

    # Act
    held = views.find(_KEY)

    # Assert
    assert held == _SEED


def test_a_table_stored_before_row_filter_existed_reads_an_empty_one(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(tmp_path, networks)
    table = TablePanel(
        id="table",
        kind="table",
        cols=12,
        rows=8,
        title=None,
        component_type="Generator",
        group_by="carrier",
        columns=(Formula(id="f1", name="p_nom", expression="Generator.p_nom", unit=None),),
        sort=None,
        total=False,
        filter=None,
        row_filter=(),
    )
    seed = (_SEED[0].model_copy(update={"panels": (table,)}),)
    views.save(_KEY, lambda held: held, seed=seed)
    path = build_views_path(build_network_record_path(tmp_path, _KEY.project, _KEY.name))
    document = json.loads(path.read_text(encoding="utf-8"))
    del document["views"][0]["panels"][0]["row_filter"]
    path.write_text(json.dumps(document), encoding="utf-8")

    # Act
    held = views.find(_KEY)

    # Assert
    assert held is not None
    assert held[0].panels == (table,)


def test_a_project_rename_carries_the_views_of_a_network_whose_mirror_record_is_gone(
    tmp_path: Path,
) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    projects = GitJsonProjectWarehouse(tmp_path, networks)
    projects.create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(tmp_path, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    old_record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    old_record.unlink()
    moved = NetworkKey(project="apex", name=_KEY.name)

    # Act
    projects.rename(_KEY.project, moved.project)

    # Assert
    assert (views.find(moved), views.find(_KEY)) == (_SEED, None)
    assert not build_views_path(old_record).exists()
    _assert_a_reopening_keeps(tmp_path, moved, _SEED)


def test_a_new_network_never_reads_views_left_under_its_name(tmp_path: Path) -> None:
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=_KEY.project))
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    record.parent.mkdir(parents=True)
    build_views_path(record).write_text('{"views": []}', encoding="utf-8")

    # Act
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )

    # Assert
    assert JsonViewWarehouse(tmp_path, networks).find(_KEY) is None


def _stop(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


def _store_a_network_with_views(
    root: Path,
) -> tuple[GitJsonNetworkWarehouse, GitJsonProjectWarehouse, JsonViewWarehouse]:
    networks = GitJsonNetworkWarehouse(root)
    projects = GitJsonProjectWarehouse(root, networks)
    projects.create(ProjectModel(name=_KEY.project))
    networks.add(
        NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa"), "create"
    )
    views = JsonViewWarehouse(root, networks)
    views.save(_KEY, lambda held: held, seed=_SEED)
    return networks, projects, views


def test_a_delete_whose_refs_cannot_be_removed_keeps_the_views(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks, _, views = _store_a_network_with_views(tmp_path)
    monkeypatch.setattr(_git, "delete_refs", _stop)

    # Act
    with pytest.raises(OSError):
        networks.delete(_KEY)

    # Assert
    assert networks.exists(_KEY)
    assert views.find(_KEY) == _SEED


def test_a_delete_stopped_before_the_views_went_leaves_none_to_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    networks, _, views = _store_a_network_with_views(tmp_path)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    monkeypatch.setattr(git_json_network_warehouse, "discard_views", _stop)

    # Act
    with pytest.raises(OSError):
        networks.delete(_KEY)

    # Assert
    assert build_views_path(record).exists()
    assert views.find(_KEY) is None
    with pytest.raises(NetworkNotFoundError):
        views.save(_KEY, lambda held: held, seed=_SEED)


def test_a_project_delete_removes_the_views_of_a_network_whose_mirror_record_is_gone(
    tmp_path: Path,
) -> None:
    # Arrange
    _, projects, _ = _store_a_network_with_views(tmp_path)
    record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    record.unlink()

    # Act
    projects.delete(_KEY.project, cascade=True)

    # Assert
    assert not build_views_path(record).exists()


def test_a_project_rename_stopped_after_its_json_intent_still_carries_the_views(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The network's mirror record is gone, so the JSON steps move no file of it when the
    rename is finished, and git then finds the mirror already moved."""
    # Arrange
    networks, projects, views = _store_a_network_with_views(tmp_path)
    old_record = build_network_record_path(tmp_path, _KEY.project, _KEY.name)
    old_record.unlink()
    moved = NetworkKey(project="apex", name=_KEY.name)
    write_intent = _json_rename.write_intent

    def write_the_intent_then_stop(root: Path, intent: _json_rename.RenameIntent) -> None:
        write_intent(root, intent)
        _stop()

    with monkeypatch.context() as stopped:
        stopped.setattr(_json_rename, "write_intent", write_the_intent_then_stop)
        with pytest.raises(OSError):
            projects.rename(_KEY.project, moved.project)

    # Act
    found = views.find(moved)

    # Assert
    assert networks.exists(moved)
    assert (found, views.find(_KEY)) == (_SEED, None)
    assert not build_views_path(old_record).exists()
    _assert_a_reopening_keeps(tmp_path, moved, _SEED)


def _assert_a_reopening_keeps(root: Path, key: NetworkKey, views: tuple[View, ...] | None) -> None:
    """A start reads a directory with a publish marker and no record as a delete made
    where NON_VERSIONED reads, and carries it into git."""
    reopened = GitJsonNetworkWarehouse(root)
    assert reopened.exists(key)
    assert JsonViewWarehouse(root, reopened).find(key) == views


def _lose_the_directory(record: Path) -> None:
    shutil.rmtree(record.parent)


def _lose_the_record(record: Path) -> None:
    record.unlink()


_LOSSES = pytest.mark.parametrize(
    "lose", [_lose_the_directory, _lose_the_record], ids=["the-directory", "the-record"]
)


@_LOSSES
def test_a_save_on_a_network_whose_mirror_is_lost_keeps_the_network_through_a_reopening(
    tmp_path: Path, lose: Callable[[Path], None]
) -> None:
    # Arrange
    _, _, views = _store_a_network_with_views(tmp_path)
    lose(build_network_record_path(tmp_path, _KEY.project, _KEY.name))

    # Act
    views.save(_KEY, lambda held: _SEED, seed=_SEED)

    # Assert
    _assert_a_reopening_keeps(tmp_path, _KEY, _SEED)


@_LOSSES
def test_a_save_stopped_as_it_writes_the_lost_mirror_again_keeps_the_network_through_a_reopening(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lose: Callable[[Path], None]
) -> None:
    # Arrange
    _, _, views = _store_a_network_with_views(tmp_path)
    lose(build_network_record_path(tmp_path, _KEY.project, _KEY.name))
    with monkeypatch.context() as stopped:
        stopped.setattr(GitJsonNetworkWarehouse, "_publish_version", _stop)

        # Act
        with pytest.raises(OSError):
            views.save(_KEY, lambda held: _SEED, seed=_SEED)

    # Assert
    assert GitJsonNetworkWarehouse(tmp_path).exists(_KEY)


def test_a_project_rename_of_a_network_whose_mirror_directory_is_lost_keeps_it_through_a_reopening(
    tmp_path: Path,
) -> None:
    # Arrange
    _, projects, _ = _store_a_network_with_views(tmp_path)
    _lose_the_directory(build_network_record_path(tmp_path, _KEY.project, _KEY.name))

    # Act
    projects.rename(_KEY.project, "apex")

    # Assert
    _assert_a_reopening_keeps(tmp_path, NetworkKey(project="apex", name=_KEY.name), None)


def _leave_views_with_no_network(root: Path, key: NetworkKey) -> None:
    """What a delete stopped after its network went leaves under the name."""
    record = build_network_record_path(root, key.project, key.name)
    record.parent.mkdir(parents=True)
    build_views_path(record).write_text('{"views": []}', encoding="utf-8")


def test_a_network_rename_never_takes_the_views_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path,
) -> None:
    # Arrange
    networks, _, views = _store_a_network_with_views(tmp_path)
    renamed = NetworkKey(project=_KEY.project, name="scenario")
    _leave_views_with_no_network(tmp_path, renamed)

    # Act
    networks.rename(_KEY, renamed.name)

    # Assert
    assert views.find(renamed) == _SEED


def test_a_project_rename_never_takes_the_views_a_stopped_delete_left_under_the_new_name(
    tmp_path: Path,
) -> None:
    # Arrange
    _, projects, views = _store_a_network_with_views(tmp_path)
    moved = NetworkKey(project="apex", name=_KEY.name)
    _leave_views_with_no_network(tmp_path, moved)

    # Act
    projects.rename(_KEY.project, moved.project)

    # Assert
    assert views.find(moved) == _SEED


def test_a_finished_project_rename_leaves_the_views_of_a_network_made_under_the_old_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rename stops with its mirror moved and its refs not, and NON_VERSIONED then
    makes the old project and network again and saves views for that one."""
    # Arrange
    networks = GitJsonNetworkWarehouse(tmp_path)
    projects = GitJsonProjectWarehouse(tmp_path, networks)
    projects.create(ProjectModel(name=_KEY.project))
    network = NetworkModel(project_name=_KEY.project, name=_KEY.name, framework_name="pypsa")
    networks.add(network, "create")
    with monkeypatch.context() as stopped:
        stopped.setattr(_git_rename, "_update_every_ref", _stop)
        with pytest.raises(OSError):
            projects.rename(_KEY.project, "apex")
    unversioned = JsonNetworkWarehouse(tmp_path)
    JsonProjectWarehouse(tmp_path, unversioned).create(ProjectModel(name=_KEY.project))
    unversioned.add(network, "create again")
    JsonViewWarehouse(tmp_path, unversioned).save(_KEY, lambda held: held, seed=_SEED)

    # Act
    reopened = GitJsonNetworkWarehouse(tmp_path)

    # Assert
    views = JsonViewWarehouse(tmp_path, reopened)
    assert views.find(NetworkKey(project="apex", name=_KEY.name)) is None
    assert views.find(_KEY) == _SEED


def _count_git_objects(root: Path) -> bytes:
    return _git._run_git(["count-objects", "-v"], cwd=root)
