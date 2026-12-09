from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_datawarehouse import ImportNotFoundError, ImportStore
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportPhase,
    ImportRequest,
    ImportStatus,
    LocatedMessage,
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


_PROBLEMS = (
    LocatedMessage(
        type="attribute-refused",
        component_type="Generator",
        name="g0",
        attribute="bus",
        message="5 is not a valid bus name; name a Bus the file holds.",
    ),
    LocatedMessage(type="more-problems", message="and 3 more problems"),
)
_REFUSED_WITH_PROBLEMS = ImportOutcome.build_failure(
    ImportFailureReason.INVALID_NETWORK_VALUES,
    "bad values",
    problems=_PROBLEMS,
    warnings=_WARNINGS,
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


def test_a_running_import_reads_its_phase_and_a_finished_one_has_none(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    queued = import_store.get(import_id).phase
    import_store.mark_running(import_id)
    reading = import_store.get(import_id).phase

    # Act
    status = import_store.mark_saving(import_id)
    saving = import_store.get(import_id).phase
    import_store.record_outcome(import_id, _SUCCEEDED)

    # Assert
    assert status is ImportStatus.RUNNING
    assert (queued, reading, saving, import_store.get(import_id).phase) == (
        None,
        ImportPhase.READING,
        ImportPhase.SAVING,
        None,
    )


def test_an_import_that_is_not_running_does_not_start_saving(import_store: ImportStore) -> None:
    # Arrange
    import_id = _submit(import_store)

    # Act
    status = import_store.mark_saving(import_id)

    # Assert
    imported = import_store.get(import_id)
    assert (status, imported.status, imported.phase) == (
        ImportStatus.QUEUED,
        ImportStatus.QUEUED,
        None,
    )


@pytest.mark.parametrize(
    "advance",
    [
        lambda import_store, import_id: None,
        lambda import_store, import_id: import_store.mark_running(import_id),
        lambda import_store, import_id: (
            import_store.mark_running(import_id),
            import_store.mark_saving(import_id),
        ),
    ],
    ids=["queued", "reading", "saving"],
)
def test_a_live_import_is_cancelled_with_no_phase_and_no_outcome(
    import_store: ImportStore, advance: Callable[[ImportStore, str], object]
) -> None:
    # Arrange
    import_id = _submit(import_store)
    advance(import_store, import_id)

    # Act
    status = import_store.mark_cancelled(import_id)

    # Assert
    imported = import_store.get(import_id)
    assert (status, imported.status, imported.phase, imported.outcome) == (
        ImportStatus.CANCELLED,
        ImportStatus.CANCELLED,
        None,
        None,
    )
    assert imported.finished_at is not None


def test_a_finished_import_is_not_cancelled(import_store: ImportStore) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.record_outcome(import_id, _SUCCEEDED)

    # Act
    status = import_store.mark_cancelled(import_id)

    # Assert
    assert status is ImportStatus.SUCCEEDED
    assert import_store.get(import_id).outcome == _SUCCEEDED


def test_a_cancelled_import_takes_no_outcome_and_does_not_start(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.mark_cancelled(import_id)

    # Act
    result = import_store.record_outcome(import_id, _SUCCEEDED)
    started = import_store.mark_running(import_id)
    saving = import_store.mark_saving(import_id)

    # Assert
    imported = import_store.get(import_id)
    assert (result, started, saving) == (
        RecordResult.CANCELLED,
        ImportStatus.CANCELLED,
        ImportStatus.CANCELLED,
    )
    assert (imported.status, imported.started_at, imported.outcome) == (
        ImportStatus.CANCELLED,
        None,
        None,
    )


@pytest.mark.parametrize(
    "outcome",
    [
        _SUCCEEDED,
        _UNREADABLE,
        _SUCCEEDED_WITH_WARNINGS,
        _UNREADABLE_WITH_WARNINGS,
        _SUCCEEDED_WITH_DROPPED,
        _UNREADABLE_WITH_DROPPED,
        _REFUSED_WITH_PROBLEMS,
    ],
    ids=[
        "succeeded",
        "failed",
        "succeeded-with-warnings",
        "failed-with-warnings",
        "succeeded-with-dropped",
        "failed-with-dropped",
        "failed-with-problems",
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


def test_only_cancelled_imports_are_listed_to_clean_up_in_submission_order(
    import_store: ImportStore,
) -> None:
    # Arrange
    first = _submit(import_store)
    queued = _submit(import_store)
    running = _submit(import_store)
    succeeded = _submit(import_store)
    second = _submit(import_store)
    import_store.mark_running(running)
    import_store.record_outcome(succeeded, _SUCCEEDED)
    import_store.mark_running(second)
    import_store.mark_cancelled(second)
    import_store.mark_cancelled(first)

    # Act
    cancelled = import_store.list_cancelled_to_clean_up()

    # Assert
    assert [listed.import_id for listed in cancelled] == [first, second]
    assert queued not in {listed.import_id for listed in cancelled}


def test_a_cancelled_import_marked_cleaned_up_is_no_longer_listed_to_clean_up(
    import_store: ImportStore,
) -> None:
    # Arrange
    cleaned = _submit(import_store)
    waiting = _submit(import_store)
    import_store.mark_cancelled(cleaned)
    import_store.mark_cancelled(waiting)

    # Act
    import_store.mark_cleaned_up(cleaned)

    # Assert
    listed = import_store.list_cancelled_to_clean_up()
    assert [cancelled.import_id for cancelled in listed] == [waiting]
    assert import_store.get(cleaned).status is ImportStatus.CANCELLED


def test_an_import_marked_cleaned_up_before_its_cancel_is_listed_to_clean_up(
    import_store: ImportStore,
) -> None:
    # Arrange
    import_id = _submit(import_store)
    import_store.mark_running(import_id)
    import_store.mark_cleaned_up(import_id)

    # Act
    import_store.mark_cancelled(import_id)

    # Assert
    listed = import_store.list_cancelled_to_clean_up()
    assert [cancelled.import_id for cancelled in listed] == [import_id]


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
        lambda import_store: import_store.mark_saving("nope"),
        lambda import_store: import_store.mark_cancelled("nope"),
        lambda import_store: import_store.mark_cleaned_up("nope"),
        lambda import_store: import_store.record_outcome("nope", _SUCCEEDED),
        lambda import_store: import_store.record_dispatch("nope", "workflow-1"),
        lambda import_store: import_store.record_redispatch("nope", "workflow-1", "workflow-2"),
    ],
    ids=[
        "mark_running",
        "mark_saving",
        "mark_cancelled",
        "mark_cleaned_up",
        "record_outcome",
        "record_dispatch",
        "record_redispatch",
    ],
)
def test_a_write_to_an_import_nobody_submitted_is_refused(
    import_store: ImportStore, write: Callable[[ImportStore], object]
) -> None:
    # Act / Assert
    with pytest.raises(ImportNotFoundError):
        write(import_store)
