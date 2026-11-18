"""What the stored document of a file-backed workflow warehouse refuses, and what a read
of a key that was never stored leaves behind."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError, WorkflowNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_models import VersionId, WorkflowKey

_KEY = WorkflowKey("Demo", "never-stored")


@pytest.fixture()
def workflows(tmp_path: Path) -> JsonWorkflowWarehouse:
    return JsonWorkflowWarehouse(tmp_path, lambda project: True)


def test_a_read_of_a_key_that_was_never_stored_leaves_no_lock_behind(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """`record_lock` makes the lock file and its parent directory, so a lookup that took
    it would leave one behind for every name a caller ever asked about."""
    with pytest.raises(WorkflowNotFoundError):
        workflows.get(_KEY)

    assert not build_workflow_record_path(tmp_path, *_KEY).parent.exists()


def test_a_stored_document_with_no_version_reads_as_a_corrupt_record(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """Without this the document would raise an IndexError from `current`."""
    path = build_workflow_record_path(tmp_path, "Demo", "empty")
    path.parent.mkdir(parents=True)
    path.write_text(
        '{"project": "Demo", "name": "empty", "created_at": "2026-11-14T00:00:00Z", "versions": []}'
    )

    with pytest.raises(CorruptRecordError):
        workflows.get(WorkflowKey("Demo", "empty"))


def test_a_rename_from_a_key_that_was_never_stored_leaves_no_lock_behind(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """A move holds both records' locks, and `record_lock` makes each one's directory, so
    a move from a name nobody stored would leave two behind."""
    with pytest.raises(WorkflowNotFoundError):
        workflows.rename(_KEY, "moved", expected_version_id=VersionId("whatever"))

    assert not build_workflow_record_path(tmp_path, *_KEY).parent.exists()
    assert not build_workflow_record_path(tmp_path, _KEY.project, "moved").parent.exists()
