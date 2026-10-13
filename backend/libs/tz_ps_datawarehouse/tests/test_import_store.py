from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_datawarehouse import ImportNotFoundError, ImportStore, StorageConfig, build_import_store
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    NetworkFileWarning,
    RecordResult,
    VersionId,
)

_SUCCEEDED = ImportOutcome.build_success(VersionId("v1"))
_UNREADABLE = ImportOutcome.build_failure(
    ImportFailureReason.NETWORK_FILE_UNREADABLE, "not a network", load_failure_reason="load_failed"
)

_WARNINGS = (
    NetworkFileWarning(message="skipped a row", component_type="Carrier"),
    NetworkFileWarning(
        message="not imported", component_type="Generator", name="g0", attribute="p_nom"
    ),
)
_SUCCEEDED_WITH_WARNINGS = ImportOutcome.build_success(VersionId("v1"), warnings=_WARNINGS)
_UNREADABLE_WITH_WARNINGS = ImportOutcome.build_failure(
    ImportFailureReason.INVALID_NETWORK_VALUES, "bad values", warnings=_WARNINGS
)


@pytest.fixture
def store(tmp_path: Path) -> ImportStore:
    return build_import_store(StorageConfig(root_path=str(tmp_path)))


def _submit(store: ImportStore) -> str:
    request = ImportRequest(
        project="acme",
        name="iberia",
        framework="pypsa",
        file_name="iberia.nc",
        staged_file="0123.nc",
    )
    return store.submit(request).import_id


def test_a_started_import_reads_running_from_when_it_first_started(store: ImportStore) -> None:
    # Arrange
    import_id = _submit(store)
    store.mark_running(import_id)
    first = store.get(import_id).started_at

    # Act
    status = store.mark_running(import_id)

    # Assert
    imported = store.get(import_id)
    assert (status, imported.status) == (ImportStatus.RUNNING, ImportStatus.RUNNING)
    assert first is not None and imported.started_at == first
    assert imported.finished_at is None and imported.outcome is None


@pytest.mark.parametrize(
    "outcome",
    [_SUCCEEDED, _UNREADABLE, _SUCCEEDED_WITH_WARNINGS, _UNREADABLE_WITH_WARNINGS],
    ids=["succeeded", "failed", "succeeded-with-warnings", "failed-with-warnings"],
)
def test_an_outcome_reads_back_as_recorded(store: ImportStore, outcome: ImportOutcome) -> None:
    # Arrange
    import_id = _submit(store)
    store.mark_running(import_id)

    # Act
    result = store.record_outcome(import_id, outcome)

    # Assert
    imported = store.get(import_id)
    assert result is RecordResult.APPLIED
    assert (imported.status, imported.outcome) == (outcome.status, outcome)
    assert imported.finished_at is not None


@pytest.mark.parametrize(
    ("second", "expected"),
    [(_SUCCEEDED, RecordResult.DUPLICATE), (_UNREADABLE, RecordResult.CONFLICT)],
    ids=["same-status", "other-status"],
)
def test_a_recorded_outcome_is_never_replaced(
    store: ImportStore, second: ImportOutcome, expected: RecordResult
) -> None:
    # Arrange
    import_id = _submit(store)
    store.record_outcome(import_id, _SUCCEEDED)

    # Act
    result = store.record_outcome(import_id, second)

    # Assert
    assert result is expected
    assert store.get(import_id).outcome == _SUCCEEDED


def test_a_late_start_does_not_reopen_a_finished_import(store: ImportStore) -> None:
    # Arrange
    import_id = _submit(store)
    store.record_outcome(import_id, _UNREADABLE)

    # Act
    status = store.mark_running(import_id)

    # Assert
    assert status is ImportStatus.FAILED
    assert store.get(import_id).status is ImportStatus.FAILED


def test_only_the_first_dispatch_claims_an_import(store: ImportStore) -> None:
    # Arrange
    import_id = _submit(store)

    # Act
    first = store.record_dispatch(import_id, "workflow-1")
    second = store.record_dispatch(import_id, "workflow-2")

    # Assert
    assert (first, second) == (RecordResult.APPLIED, RecordResult.DUPLICATE)


def test_a_redispatch_moves_the_claim_from_the_workflow_that_holds_it(
    store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(store)
    store.record_dispatch(import_id, "workflow-1")

    # Act
    result = store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Assert
    assert (result, store.get(import_id).workflow_id) == (RecordResult.APPLIED, "workflow-2")


def test_a_redispatch_from_a_workflow_that_no_longer_holds_the_claim_moves_nothing(
    store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(store)
    store.record_dispatch(import_id, "workflow-1")
    store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Act
    result = store.record_redispatch(import_id, "workflow-1", "workflow-3")

    # Assert
    assert (result, store.get(import_id).workflow_id) == (RecordResult.DUPLICATE, "workflow-2")


def test_a_redispatch_of_a_finished_import_moves_nothing(store: ImportStore) -> None:
    # Arrange
    import_id = _submit(store)
    store.record_dispatch(import_id, "workflow-1")
    store.record_outcome(import_id, _SUCCEEDED)

    # Act
    result = store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Assert
    assert (result, store.get(import_id).workflow_id) == (RecordResult.DUPLICATE, "workflow-1")


@pytest.mark.parametrize(
    "write",
    [
        lambda store: store.mark_running("nope"),
        lambda store: store.record_outcome("nope", _SUCCEEDED),
        lambda store: store.record_dispatch("nope", "workflow-1"),
        lambda store: store.record_redispatch("nope", "workflow-1", "workflow-2"),
    ],
    ids=["mark_running", "record_outcome", "record_dispatch", "record_redispatch"],
)
def test_a_write_to_an_import_nobody_submitted_is_refused(
    store: ImportStore, write: Callable[[ImportStore], object]
) -> None:
    # Act / Assert
    with pytest.raises(ImportNotFoundError):
        write(store)
