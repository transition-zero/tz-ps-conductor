from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    AttachmentsTooLargeError,
    ConstraintsChange,
    CorruptRecordError,
    StepSave,
    StorageConfig,
    TimestepsChange,
    Warehouse,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_models import (
    AuthoringStep,
    CustomConstraint,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
)

KEY = NetworkKey(project="acme", name="baseline")

ATTACHMENTS = {"stub/blob.bin": bytes(range(256)), "stub/other.json": b'{"kept": true}'}


def _build(root: Path, kind: WarehouseKind) -> Warehouse:
    return build_warehouse(StorageConfig(root_path=str(root), warehouse_kind=kind))


@pytest.fixture(params=[WarehouseKind.NON_VERSIONED, WarehouseKind.GIT], ids=["json", "git"])
def kind(request: pytest.FixtureRequest) -> WarehouseKind:
    held: WarehouseKind = request.param
    return held


def _save_with_attachments(warehouse: Warehouse) -> None:
    warehouse.projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name="stub", timesteps=("t0", "t1")
    )
    network.attachments = ATTACHMENTS
    warehouse.networks.add(network, "with attachments")


def test_a_project_rename_keeps_the_attachments(tmp_path: Path, kind: WarehouseKind) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    _save_with_attachments(warehouse)

    # Act
    warehouse.projects.rename(KEY.project, "zenith")

    # Assert
    renamed = NetworkKey(project="zenith", name=KEY.name)
    assert dict(warehouse.networks.get_version(renamed).network.attachments) == ATTACHMENTS
    reopened = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    assert dict(reopened.networks.get_version(renamed).network.attachments) == ATTACHMENTS


def test_a_network_rename_keeps_the_attachments(tmp_path: Path, kind: WarehouseKind) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    _save_with_attachments(warehouse)

    # Act
    warehouse.networks.rename(KEY, "renamed")

    # Assert
    renamed = NetworkKey(project=KEY.project, name="renamed")
    assert dict(warehouse.networks.get_version(renamed).network.attachments) == ATTACHMENTS
    reopened = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    assert dict(reopened.networks.get_version(renamed).network.attachments) == ATTACHMENTS


def test_a_step_save_writes_the_step_networks_attachments(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    _save_with_attachments(warehouse)
    held = warehouse.networks.get_version(KEY)
    network = held.network
    changed = {"stub/blob.bin": b"changed by the step"}
    network.attachments = changed
    step = AuthoringStep(workflow_run_id="run", step_key="save")

    # Act
    warehouse.networks.update(
        KEY,
        StepSave(network, step),
        "a step's save",
        parent_version_id=held.version.version_id,
    )

    # Assert
    assert dict(warehouse.networks.get_version(KEY).network.attachments) == changed


def test_a_git_publish_that_keeps_the_attachments_keeps_the_mirror_directory(
    tmp_path: Path,
) -> None:
    # Arrange
    warehouse = _build(tmp_path, WarehouseKind.GIT)
    _save_with_attachments(warehouse)
    held = sorted((tmp_path / "projects").rglob("attachments-*"))

    # Act
    warehouse.networks.update(KEY, TimestepsChange((0,)), "a change that holds no model")

    # Assert
    assert sorted((tmp_path / "projects").rglob("attachments-*")) == held


_CONTENT_FORMS = {
    "status": (None, NetworkStatus.FAILED),
    "timesteps": (TimestepsChange((0, 1)), None),
    "constraints": (ConstraintsChange((CustomConstraint(name="c", expression="1 <= 2"),)), None),
}


@pytest.mark.parametrize("form", list(_CONTENT_FORMS))
def test_every_content_form_keeps_the_attachments(
    tmp_path: Path, kind: WarehouseKind, form: str
) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    _save_with_attachments(warehouse)
    content, status = _CONTENT_FORMS[form]

    # Act
    warehouse.networks.update(KEY, content, "a change that holds no model", status=status)

    # Assert
    assert dict(warehouse.networks.get_version(KEY).network.attachments) == ATTACHMENTS
    reopened = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    assert dict(reopened.networks.get_version(KEY).network.attachments) == ATTACHMENTS


def test_a_lowered_cap_refuses_only_a_changed_attachment(
    tmp_path: Path, kind: WarehouseKind
) -> None:
    # Arrange
    warehouse = _build(tmp_path, kind)
    _save_with_attachments(warehouse)
    lowered = build_warehouse(
        StorageConfig(root_path=str(tmp_path), warehouse_kind=kind, attachment_cap_bytes=10)
    )
    held = lowered.networks.get_version(KEY).network

    # Act
    lowered.networks.update(KEY, held, "unchanged attachments")
    held.attachments = {**ATTACHMENTS, "stub/blob.bin": b"changed"}
    with pytest.raises(AttachmentsTooLargeError) as refused:
        lowered.networks.update(KEY, held, "a changed attachment")

    # Assert
    assert refused.value.cap_bytes == 10
    assert dict(lowered.networks.get_version(KEY).network.attachments) == ATTACHMENTS


def test_an_attachment_changed_where_non_versioned_reads_it_is_imported_into_git(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_with_attachments(_build(tmp_path, WarehouseKind.GIT))
    mirror = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    edited = mirror.networks.get_version(KEY).network
    edited.attachments = {"stub/blob.bin": b"edited outside git"}
    mirror.networks.update(KEY, edited, "edited outside git")

    # Act
    reopened = _build(tmp_path, WarehouseKind.GIT)

    # Assert
    held = reopened.networks.get_version(KEY).network
    assert dict(held.attachments) == {"stub/blob.bin": b"edited outside git"}


def test_a_deleted_json_network_leaves_no_attachments(tmp_path: Path) -> None:
    # Arrange
    warehouse = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    _save_with_attachments(warehouse)
    directories = list((tmp_path / "projects").rglob("attachments-*"))
    assert directories

    # Act
    warehouse.networks.delete(KEY)

    # Assert
    assert not any(directory.exists() for directory in directories)


def test_a_json_record_whose_attachments_directory_is_missing_is_corrupt(
    tmp_path: Path,
) -> None:
    # Arrange
    warehouse = _build(tmp_path, WarehouseKind.NON_VERSIONED)
    _save_with_attachments(warehouse)
    for directory in (tmp_path / "projects").rglob("attachments-*"):
        shutil.rmtree(directory)

    # Act / Assert
    with pytest.raises(CorruptRecordError):
        warehouse.networks.get_version(KEY)
