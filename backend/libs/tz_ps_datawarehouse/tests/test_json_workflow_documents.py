"""Where a file-backed workflow warehouse puts the document and the code, what it
refuses, and what a read of a key that was never stored leaves behind."""

from __future__ import annotations

from pathlib import Path

import pytest
from tz_ps_datawarehouse import CorruptRecordError, WorkflowNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_code_path,
    build_workflow_record_path,
    build_workflow_version_code_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
    StoredWorkflowDocument,
)
from tz_ps_models import VersionId, WorkflowKey, WorkflowSave, hash_workflow_code

_KEY = WorkflowKey("Demo", "never-stored")
_STORED = WorkflowKey("Demo", "raise-gas")
_FIRST_CODE = "# raise-gas\nTARGET = 1\n"
_SECOND_CODE = "# raise-gas\nTARGET = 2\n"


@pytest.fixture()
def workflows(tmp_path: Path) -> JsonWorkflowWarehouse:
    return JsonWorkflowWarehouse(tmp_path, lambda project: True, lambda project: None)


def _build_save(code: str = _FIRST_CODE, title: str = "First") -> WorkflowSave:
    return WorkflowSave(key=_STORED, code=code, title=title)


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


def test_a_document_naming_another_key_reads_as_a_corrupt_record(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """Every write builds its path from the document's own key, so a save onto a document
    that names another workflow would write into that other workflow's directory."""
    # Arrange
    other = WorkflowKey("Demo", "other")
    kept = workflows.add(WorkflowSave(key=other, code=_SECOND_CODE, title="Other"))
    stored = workflows.add(_build_save())
    other_document = build_workflow_record_path(tmp_path, *other).read_text(encoding="utf-8")
    build_workflow_record_path(tmp_path, *_STORED).write_text(other_document, encoding="utf-8")

    # Act and assert
    with pytest.raises(CorruptRecordError):
        workflows.save(
            _build_save(code="# late\n", title="Late"),
            expected_version_id=stored.version.version_id,
        )

    assert workflows.get(other).version.version_id == kept.version.version_id
    assert workflows.read_code(other) == _SECOND_CODE


def test_a_save_writes_the_module_in_the_workflow_s_own_directory(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """The code sits in the project directory, so a copy of that directory carries the
    workflows in it."""
    record = workflows.add(_build_save())

    version_code = build_workflow_version_code_path(tmp_path, *_STORED, record.version.code_hash)
    assert version_code.read_text(encoding="utf-8") == _FIRST_CODE
    assert build_workflow_code_path(tmp_path, *_STORED).read_text(encoding="utf-8") == _FIRST_CODE


def test_each_version_keeps_its_own_module_and_the_current_one_stands_beside_the_document(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    first = workflows.add(_build_save())

    workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    directory = build_workflow_record_path(tmp_path, *_STORED).parent
    assert sorted(path.name for path in (directory / "code").iterdir()) == sorted(
        [f"{hash_workflow_code(_FIRST_CODE)}.py", f"{hash_workflow_code(_SECOND_CODE)}.py"]
    )
    assert build_workflow_code_path(tmp_path, *_STORED).read_text(encoding="utf-8") == _SECOND_CODE


def test_a_restore_writes_no_second_copy_of_the_module_it_takes(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """A module is named by the hash of its own text, so the restored version names the
    file that is already there."""
    first = workflows.add(_build_save())
    second = workflows.save(
        _build_save(code=_SECOND_CODE, title="Second"),
        expected_version_id=first.version.version_id,
    )

    workflows.restore_version(
        _STORED, first.version.version_id, expected_version_id=second.version.version_id
    )

    directory = build_workflow_record_path(tmp_path, *_STORED).parent
    assert len(list((directory / "code").iterdir())) == 2
    assert build_workflow_code_path(tmp_path, *_STORED).read_text(encoding="utf-8") == _FIRST_CODE


def test_a_read_refuses_a_module_whose_text_hashes_to_another_value(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """The hash is the version's code identity, so text that does not hash back is not the
    code of that version."""
    record = workflows.add(_build_save())
    build_workflow_version_code_path(tmp_path, *_STORED, record.version.code_hash).write_text(
        "# edited by hand\n", encoding="utf-8"
    )

    with pytest.raises(CorruptRecordError):
        workflows.read_code(_STORED)


def test_a_read_of_a_version_whose_module_is_gone_raises(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    record = workflows.add(_build_save())
    build_workflow_version_code_path(tmp_path, *_STORED, record.version.code_hash).unlink()

    with pytest.raises(CorruptRecordError):
        workflows.read_code(_STORED, version_id=VersionId.LATEST)


def test_an_unfiltered_listing_holds_a_workflow_whose_project_has_no_record(
    workflows: JsonWorkflowWarehouse,
) -> None:
    """A listing globs the project directories rather than reading the project records, so
    it answers the workflows of a project whose own record is absent."""
    workflows.add(_build_save())

    assert [record.key for record in workflows.list()] == [_STORED]


def test_a_rename_from_a_key_that_was_never_stored_leaves_no_lock_behind(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """A move holds both records' locks, and `record_lock` makes each one's directory, so
    a move from a name nobody stored would leave two behind."""
    with pytest.raises(WorkflowNotFoundError):
        workflows.rename(_KEY, "moved", expected_version_id=VersionId("whatever"))

    assert not build_workflow_record_path(tmp_path, *_KEY).parent.exists()
    assert not build_workflow_record_path(tmp_path, _KEY.project, "moved").parent.exists()


def test_a_delete_takes_the_code_with_the_document(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """The workflow's directory holds the code of that workflow alone, so a delete that
    left it would leave every version's module behind for good."""
    workflows.add(_build_save())
    directory = build_workflow_record_path(tmp_path, *_STORED).parent

    workflows.delete(_STORED)

    assert not build_workflow_code_path(tmp_path, *_STORED).exists()
    assert not (directory / "code").exists()


def test_a_rename_copies_the_code_before_it_clears_the_old_name(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """The copy goes before the delete, as the document write does: a stop between them
    must leave the workflow readable where it still is."""
    first = workflows.add(_build_save())
    moved = WorkflowKey(_STORED.project, "raise-gas-fast")

    workflows.rename(_STORED, moved.name, expected_version_id=first.version.version_id)

    assert build_workflow_code_path(tmp_path, *moved).read_text(encoding="utf-8") == _FIRST_CODE
    assert (
        build_workflow_version_code_path(tmp_path, *moved, first.version.code_hash).read_text(
            encoding="utf-8"
        )
        == _FIRST_CODE
    )


def test_a_read_answers_a_module_with_windows_line_endings_unchanged(
    workflows: JsonWorkflowWarehouse,
) -> None:
    """A read that translated CRLF to LF would hash to another value and raise
    CorruptRecordError for a version the save took."""
    code = "# raise-gas\r\nTARGET = 1\r\n"

    workflows.add(_build_save(code=code))

    assert workflows.read_code(_STORED) == code


def _raise_instead_of_writing(
    self: JsonWorkflowWarehouse, document: StoredWorkflowDocument
) -> None:
    raise _DocumentWriteFailed


class _DocumentWriteFailed(RuntimeError):
    pass


def test_a_save_whose_document_write_fails_leaves_the_current_module_beside_it(
    tmp_path: Path, workflows: JsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = workflows.add(_build_save())
    monkeypatch.setattr(JsonWorkflowWarehouse, "_write_document", _raise_instead_of_writing)

    with pytest.raises(_DocumentWriteFailed):
        workflows.save(
            _build_save(code=_SECOND_CODE, title="Second"),
            expected_version_id=first.version.version_id,
        )

    code_path = build_workflow_code_path(tmp_path, *_STORED)
    assert code_path.read_text(encoding="utf-8") == _FIRST_CODE


def test_an_add_whose_document_write_fails_leaves_no_module_beside_the_absent_document(
    tmp_path: Path, workflows: JsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(JsonWorkflowWarehouse, "_write_document", _raise_instead_of_writing)

    with pytest.raises(_DocumentWriteFailed):
        workflows.add(_build_save())

    assert not build_workflow_code_path(tmp_path, *_STORED).exists()


def test_a_rename_whose_source_delete_fails_leaves_the_workflow_under_its_old_name(
    tmp_path: Path, workflows: JsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The destination is published before the source goes. A delete that fails there
    would leave the record under both names, and the retry would then be refused."""
    # Arrange
    moved = WorkflowKey(_STORED.project, "plan")
    first = workflows.add(_build_save())
    delete_record = JsonWorkflowWarehouse._delete_record

    def refuse_the_source(self: JsonWorkflowWarehouse, path: Path) -> None:
        if path == build_workflow_record_path(tmp_path, _STORED.project, _STORED.name):
            raise OSError("the process stopped here")
        delete_record(self, path)

    # Act
    monkeypatch.setattr(JsonWorkflowWarehouse, "_delete_record", refuse_the_source)
    with pytest.raises(OSError):
        workflows.rename(_STORED, moved.name, expected_version_id=first.version.version_id)
    monkeypatch.undo()

    # Assert
    assert workflows.exists(_STORED)
    assert not workflows.exists(moved)
    retried = workflows.rename(_STORED, moved.name, expected_version_id=first.version.version_id)
    assert retried.key == moved
    assert [version.title for version in workflows.list_versions(moved)] == ["First"]


def test_a_rename_whose_code_unlink_fails_leaves_the_workflow_under_its_new_name(
    tmp_path: Path, workflows: JsonWorkflowWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``_delete_record`` removes the source document before its code, so a failure between
    the two leaves no source document to go back to. The destination must then stand: a
    withdrawal there would leave no readable record under either name."""
    # Arrange
    moved = WorkflowKey(_STORED.project, "plan")
    first = workflows.add(_build_save())

    def refuse_the_code_unlink(root: Path, project: str, name: str) -> Path:
        if (project, name) == (_STORED.project, _STORED.name):
            raise OSError("the disk refused the code file")
        return build_workflow_code_path(root, project, name)

    # Act
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound.git_document_store."
        "json_workflow_warehouse.build_workflow_code_path",
        refuse_the_code_unlink,
    )
    renamed = workflows.rename(_STORED, moved.name, expected_version_id=first.version.version_id)
    monkeypatch.undo()

    # Assert
    assert renamed.key == moved
    assert workflows.exists(moved)
    assert not workflows.exists(_STORED)
    assert [version.title for version in workflows.list_versions(moved)] == ["First"]
    assert workflows.read_code(moved, version_id=first.version.version_id) == _FIRST_CODE


def test_a_stored_document_that_is_not_utf_8_reads_as_a_corrupt_record(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """Without this the read raises the builtin `UnicodeDecodeError`, which no transport
    maps, where `_read_version_code` already answers a corrupt record for the same cause."""
    workflows.add(_build_save())
    path = build_workflow_record_path(tmp_path, *_STORED)
    path.write_bytes(b'{"project": "Demo", "name": "\xff\xfe raise-gas"}')

    with pytest.raises(CorruptRecordError):
        workflows.get(_STORED)
    with pytest.raises(CorruptRecordError):
        workflows.list(_STORED.project)


def test_a_stored_document_whose_identity_holds_the_nul_character_reads_as_corrupt(
    tmp_path: Path, workflows: JsonWorkflowWarehouse
) -> None:
    """The sibling identity models refuse a NUL, so this one must too. `_load_document` turns the
    validation error into a corrupt record, as it does for every other malformed document."""
    workflows.add(_build_save())
    path = build_workflow_record_path(tmp_path, *_STORED)
    held = path.read_text(encoding="utf-8")
    path.write_text(held.replace('"name":"raise-gas"', '"name":"bad\\u0000name"'), encoding="utf-8")

    with pytest.raises(CorruptRecordError):
        workflows.get(_STORED)
