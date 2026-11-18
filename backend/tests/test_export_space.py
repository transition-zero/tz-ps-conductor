"""The start-up sweep of export objects: it deletes what an ended or unknown export left, and
nothing of an export still to run."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import ExportStore, StorageConfig, build_export_store
from tz_ps_models import ExportOutcome, ExportRequest, ObjectKey, VersionId
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.support.export_objects import write_export_objects
from tz_ps_conductor.export_space import ExportSpace, discard_ended_export_objects

_REQUEST = ExportRequest(
    project="acme",
    name="iberia",
    version_id=VersionId("v1"),
    framework="PyPSA",
    format="pypsa-netcdf",
    file_name="iberia.nc",
)


@pytest.fixture
def store(tmp_path: Path) -> ExportStore:
    return build_export_store(StorageConfig(root_path=str(tmp_path)))


@pytest.fixture
def space() -> ExportSpace:
    return ExportSpace(InMemoryObjectStore())


def _list_held(space: ExportSpace) -> list[str]:
    return sorted(space.object_store.iterate_keys_under(ObjectKey("exports")))


def test_an_ended_export_loses_its_file_and_its_input(
    space: ExportSpace, store: ExportStore
) -> None:
    # Arrange
    export_id = store.submit(_REQUEST).export_id
    store.record_outcome(export_id, ExportOutcome.build_success(space.build_file_key(export_id)))
    write_export_objects(space, export_id)

    # Act
    discarded = discard_ended_export_objects(space, store)

    # Assert
    assert (discarded, _list_held(space)) == ([export_id], [])


def test_an_export_still_to_run_keeps_its_input(space: ExportSpace, store: ExportStore) -> None:
    # Arrange
    export_id = store.submit(_REQUEST).export_id
    store.mark_running(export_id)
    write_export_objects(space, export_id)
    held = _list_held(space)

    # Act
    discarded = discard_ended_export_objects(space, store)

    # Assert
    assert (discarded, _list_held(space)) == ([], held)


def test_the_objects_of_an_export_the_store_never_held_are_deleted(
    space: ExportSpace, store: ExportStore
) -> None:
    # Arrange
    write_export_objects(space, "unknown-export")

    # Act
    discarded = discard_ended_export_objects(space, store)

    # Assert
    assert (discarded, _list_held(space)) == (["unknown-export"], [])


def test_a_cancelled_export_loses_what_its_own_clean_up_left(
    space: ExportSpace, store: ExportStore
) -> None:
    """An outcome step that never ran leaves a cancelled export's file for this sweep."""
    # Arrange
    export_id = store.submit(_REQUEST).export_id
    store.mark_running(export_id)
    store.mark_cancelled(export_id)
    write_export_objects(space, export_id)

    # Act
    discarded = discard_ended_export_objects(space, store)

    # Assert
    assert (discarded, _list_held(space)) == ([export_id], [])
