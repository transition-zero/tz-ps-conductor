from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_datawarehouse import ImportNotFoundError, ImportStore
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    NetworkFileWarning,
    NulCharacterError,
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
_SUCCEEDED_WITH_DROPPED = ImportOutcome.build_success(
    VersionId("v1"), warnings=_WARNINGS, dropped_warnings=4812
)
_UNREADABLE_WITH_DROPPED = ImportOutcome.build_failure(
    ImportFailureReason.INVALID_NETWORK_VALUES,
    "bad values",
    warnings=_WARNINGS,
    dropped_warnings=7,
)


_REQUEST = ImportRequest(
    project="acme",
    name="iberia",
    framework="PyPSA",
    format="pypsa-netcdf",
    file_name="iberia.nc",
    staged_file="0123.nc",
)


def _submit(import_store: ImportStore) -> str:
    return import_store.submit(_REQUEST).import_id


def test_a_submitted_import_reads_back_its_request(import_store: ImportStore) -> None:
    # Act
    import_id = _submit(import_store)

    # Assert
    assert import_store.get(import_id).request == _REQUEST


@pytest.mark.parametrize(
    ("framework", "expected_format"),
    [("PyPSA", "pypsa-netcdf"), ("calliope", "calliope-netcdf")],
)
def test_an_import_recorded_before_formats_reads_with_the_netcdf_format_of_its_framework(
    build_store_over_an_import_without_format: Callable[[str, str], ImportStore],
    framework: str,
    expected_format: str,
) -> None:
    # Arrange
    import_store = build_store_over_an_import_without_format("before-formats", framework)

    # Act
    imported = import_store.get("before-formats")

    # Assert
    assert (imported.request.framework, imported.request.format) == (framework, expected_format)


def test_a_started_import_reads_running_from_when_it_first_started(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.mark_running(import_id)
    first = import_store.get(import_id).started_at

    # Act
    status = import_store.mark_running(import_id)

    # Assert
    imported = import_store.get(import_id)
    assert (status, imported.status) == (ImportStatus.RUNNING, ImportStatus.RUNNING)
    assert first is not None and imported.started_at == first
    assert imported.finished_at is None and imported.outcome is None


@pytest.mark.parametrize(
    "outcome",
    [
        _SUCCEEDED,
        _UNREADABLE,
        _SUCCEEDED_WITH_WARNINGS,
        _UNREADABLE_WITH_WARNINGS,
        _SUCCEEDED_WITH_DROPPED,
        _UNREADABLE_WITH_DROPPED,
    ],
    ids=[
        "succeeded",
        "failed",
        "succeeded-with-warnings",
        "failed-with-warnings",
        "succeeded-with-dropped",
        "failed-with-dropped",
    ],
)
def test_an_outcome_reads_back_as_recorded(
    import_store: ImportStore, outcome: ImportOutcome
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.mark_running(import_id)

    # Act
    result = import_store.record_outcome(import_id, outcome)

    # Assert
    imported = import_store.get(import_id)
    assert result is RecordResult.APPLIED
    assert (imported.status, imported.outcome) == (outcome.status, outcome)
    assert imported.finished_at is not None


def test_a_failure_detail_holding_the_nul_character_keeps_its_other_characters(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    outcome = ImportOutcome.build_failure(
        ImportFailureReason.INVALID_NETWORK_VALUES, "bus 'b\x000' is not valid"
    )

    # Act
    import_store.record_outcome(import_id, outcome)

    # Assert
    recorded = import_store.get(import_id).outcome
    assert recorded is not None and recorded.detail == "bus 'b\ufffd0' is not valid"


@pytest.mark.parametrize(
    ("second", "expected"),
    [(_SUCCEEDED, RecordResult.DUPLICATE), (_UNREADABLE, RecordResult.CONFLICT)],
    ids=["same-status", "other-status"],
)
def test_a_recorded_outcome_is_never_replaced(
    import_store: ImportStore, second: ImportOutcome, expected: RecordResult
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_outcome(import_id, _SUCCEEDED)

    # Act
    result = import_store.record_outcome(import_id, second)

    # Assert
    assert result is expected
    assert import_store.get(import_id).outcome == _SUCCEEDED


def test_a_late_start_does_not_reopen_a_finished_import(import_store: ImportStore) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_outcome(import_id, _UNREADABLE)

    # Act
    status = import_store.mark_running(import_id)

    # Assert
    assert status is ImportStatus.FAILED
    assert import_store.get(import_id).status is ImportStatus.FAILED


def test_only_the_first_dispatch_claims_an_import(import_store: ImportStore) -> None:
    # Arrange
    import_id = _submit(import_store)

    # Act
    first = import_store.record_dispatch(import_id, "workflow-1")
    second = import_store.record_dispatch(import_id, "workflow-2")

    # Assert
    assert (first, second) == (RecordResult.APPLIED, RecordResult.DUPLICATE)


def test_a_redispatch_moves_the_claim_from_the_workflow_that_holds_it(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_dispatch(import_id, "workflow-1")

    # Act
    result = import_store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Assert
    assert (result, import_store.get(import_id).workflow_id) == (RecordResult.APPLIED, "workflow-2")


def test_a_redispatch_from_a_workflow_that_no_longer_holds_the_claim_moves_nothing(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_dispatch(import_id, "workflow-1")
    import_store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Act
    result = import_store.record_redispatch(import_id, "workflow-1", "workflow-3")

    # Assert
    assert (result, import_store.get(import_id).workflow_id) == (
        RecordResult.DUPLICATE,
        "workflow-2",
    )


def test_a_redispatch_of_a_finished_import_moves_nothing(import_store: ImportStore) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_dispatch(import_id, "workflow-1")
    import_store.record_outcome(import_id, _SUCCEEDED)

    # Act
    result = import_store.record_redispatch(import_id, "workflow-1", "workflow-2")

    # Assert
    assert (result, import_store.get(import_id).workflow_id) == (
        RecordResult.DUPLICATE,
        "workflow-1",
    )


def test_a_dispatch_to_a_workflow_id_holding_the_nul_character_is_refused(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)

    # Act
    with pytest.raises(NulCharacterError):
        import_store.record_dispatch(import_id, "workflow\x00name")

    # Assert
    assert import_store.get(import_id).workflow_id is None


def test_a_redispatch_to_a_workflow_id_holding_the_nul_character_is_refused(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_dispatch(import_id, "workflow-1")

    # Act
    with pytest.raises(NulCharacterError):
        import_store.record_redispatch(import_id, "workflow-1", "workflow\x00name")

    # Assert
    assert import_store.get(import_id).workflow_id == "workflow-1"


@pytest.mark.parametrize(
    "write",
    [
        lambda import_store: import_store.mark_running("nope"),
        lambda import_store: import_store.record_outcome("nope", _SUCCEEDED),
        lambda import_store: import_store.record_dispatch("nope", "workflow-1"),
        lambda import_store: import_store.record_redispatch("nope", "workflow-1", "workflow-2"),
    ],
    ids=["mark_running", "record_outcome", "record_dispatch", "record_redispatch"],
)
def test_a_write_to_an_import_nobody_submitted_is_refused(
    import_store: ImportStore, write: Callable[[ImportStore], object]
) -> None:
    # Act / Assert
    with pytest.raises(ImportNotFoundError):
        write(import_store)
