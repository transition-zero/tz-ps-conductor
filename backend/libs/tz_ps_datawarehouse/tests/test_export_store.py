from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_datawarehouse import ExportNotFoundError, ExportStore
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    ExportRequest,
    ExportStatus,
    NulCharacterError,
    ObjectKey,
    RecordResult,
    VersionId,
)
from tz_ps_models.network_export import build_unresolved_constraint_problem

_SUCCEEDED = ExportOutcome.build_success(ObjectKey("exports/e1/file"))
_UNWRITABLE = ExportOutcome.build_failure(
    ExportFailureReason.NETWORK_FILE_UNWRITABLE, "the writer refused the network"
)

# The problems one Calliope write really answers: the builders the writer calls, and two
# constraints, because the writer reports every constraint it refused.
_PROBLEMS = (
    build_unresolved_constraint_problem("ghost", "the constraint does not resolve on Calliope"),
    build_unresolved_constraint_problem("over zero", "the constraint divides by zero"),
)
_UNWRITABLE_WITH_PROBLEMS = ExportOutcome.build_failure(
    ExportFailureReason.NETWORK_FILE_UNWRITABLE,
    "this format cannot write 2 parts of this network: …",
    problems=_PROBLEMS,
)

_REQUEST = ExportRequest(
    project="acme",
    name="iberia",
    version_id=VersionId("v3"),
    framework="PyPSA",
    format="pypsa-netcdf",
    file_name="iberia.nc",
)

# Only a Calliope write locates a problem, so the outcome that holds one is a Calliope
# export's.
_CALLIOPE_REQUEST = ExportRequest(
    project="acme",
    name="baseline",
    version_id=VersionId("v3"),
    framework="Calliope",
    format="calliope-netcdf",
    file_name="baseline.nc",
)


def _submit(export_store: ExportStore, request: ExportRequest = _REQUEST) -> str:
    return export_store.submit(request).export_id


def test_a_submitted_export_reads_back_its_request_as_queued(export_store: ExportStore) -> None:
    # Act
    export_id = _submit(export_store)

    # Assert
    exported = export_store.get(export_id)
    assert (exported.request, exported.status) == (_REQUEST, ExportStatus.QUEUED)
    assert exported.outcome is None and exported.workflow_id is None


def test_an_export_exists_once_submitted(export_store: ExportStore) -> None:
    # Act
    export_id = _submit(export_store)

    # Assert
    assert (export_store.has_export(export_id), export_store.has_export("nope")) == (True, False)


def test_a_started_export_reads_running_from_when_it_first_started(
    export_store: ExportStore,
) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.mark_running(export_id)
    first = export_store.get(export_id).started_at

    # Act
    status = export_store.mark_running(export_id)

    # Assert
    exported = export_store.get(export_id)
    assert (status, exported.status) == (ExportStatus.RUNNING, ExportStatus.RUNNING)
    assert first is not None and exported.started_at == first
    assert exported.finished_at is None and exported.outcome is None


@pytest.mark.parametrize(
    ("request_", "outcome"),
    [
        (_REQUEST, _SUCCEEDED),
        (_REQUEST, _UNWRITABLE),
        (_CALLIOPE_REQUEST, _UNWRITABLE_WITH_PROBLEMS),
    ],
    ids=["succeeded", "failed", "failed-with-problems"],
)
def test_an_outcome_reads_back_as_recorded(
    export_store: ExportStore, request_: ExportRequest, outcome: ExportOutcome
) -> None:
    # Arrange
    export_id = _submit(export_store, request_)
    export_store.mark_running(export_id)

    # Act
    result = export_store.record_outcome(export_id, outcome)

    # Assert
    exported = export_store.get(export_id)
    assert result is RecordResult.APPLIED
    assert (exported.status, exported.outcome) == (outcome.status, outcome)
    assert exported.finished_at is not None


def test_a_failure_detail_holding_the_nul_character_keeps_its_other_characters(
    export_store: ExportStore,
) -> None:
    # Arrange
    export_id = _submit(export_store)
    outcome = ExportOutcome.build_failure(ExportFailureReason.UNKNOWN, "bus 'b\x000' failed")

    # Act
    export_store.record_outcome(export_id, outcome)

    # Assert
    recorded = export_store.get(export_id).outcome
    assert recorded is not None and recorded.detail == "bus 'b�0' failed"


@pytest.mark.parametrize(
    ("second", "expected"),
    [(_SUCCEEDED, RecordResult.DUPLICATE), (_UNWRITABLE, RecordResult.CONFLICT)],
    ids=["same-status", "other-status"],
)
def test_a_recorded_outcome_is_never_replaced(
    export_store: ExportStore, second: ExportOutcome, expected: RecordResult
) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_outcome(export_id, _SUCCEEDED)

    # Act
    result = export_store.record_outcome(export_id, second)

    # Assert
    assert result is expected
    assert export_store.get(export_id).outcome == _SUCCEEDED


def test_a_late_start_does_not_reopen_a_finished_export(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_outcome(export_id, _UNWRITABLE)

    # Act
    status = export_store.mark_running(export_id)

    # Assert
    assert status is ExportStatus.FAILED
    assert export_store.get(export_id).status is ExportStatus.FAILED


@pytest.mark.parametrize("start", [True, False], ids=["running", "queued"])
def test_a_cancelled_export_reads_cancelled_with_no_outcome(
    export_store: ExportStore, start: bool
) -> None:
    # Arrange
    export_id = _submit(export_store)
    if start:
        export_store.mark_running(export_id)

    # Act
    status = export_store.mark_cancelled(export_id)

    # Assert
    exported = export_store.get(export_id)
    assert (status, exported.status) == (ExportStatus.CANCELLED, ExportStatus.CANCELLED)
    assert exported.outcome is None and exported.finished_at is not None


def test_cancelling_a_cancelled_export_changes_nothing(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.mark_cancelled(export_id)
    first = export_store.get(export_id).finished_at

    # Act
    status = export_store.mark_cancelled(export_id)

    # Assert
    assert status is ExportStatus.CANCELLED
    assert export_store.get(export_id).finished_at == first


def test_a_finished_export_is_not_cancelled(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_outcome(export_id, _SUCCEEDED)

    # Act
    status = export_store.mark_cancelled(export_id)

    # Assert
    assert status is ExportStatus.SUCCEEDED
    assert export_store.get(export_id).outcome == _SUCCEEDED


def test_an_outcome_recorded_after_a_cancel_is_dropped(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.mark_running(export_id)
    export_store.mark_cancelled(export_id)

    # Act
    result = export_store.record_outcome(export_id, _SUCCEEDED)

    # Assert
    exported = export_store.get(export_id)
    assert result is RecordResult.CANCELLED
    assert (exported.status, exported.outcome) == (ExportStatus.CANCELLED, None)


def test_a_late_start_does_not_reopen_a_cancelled_export(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.mark_cancelled(export_id)

    # Act
    status = export_store.mark_running(export_id)

    # Assert
    assert status is ExportStatus.CANCELLED
    assert export_store.get(export_id).started_at is None


def test_a_cancelled_export_is_no_pending_dispatch(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.mark_cancelled(export_id)

    # Act / Assert
    assert export_store.list_pending_dispatches() == []


def test_only_the_first_dispatch_claims_an_export(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)

    # Act
    first = export_store.record_dispatch(export_id, "workflow-1")
    second = export_store.record_dispatch(export_id, "workflow-2")

    # Assert
    assert (first, second) == (RecordResult.APPLIED, RecordResult.DUPLICATE)
    assert export_store.get(export_id).workflow_id == "workflow-1"


def test_a_redispatch_moves_the_claim_only_from_the_workflow_that_holds_it(
    export_store: ExportStore,
) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_dispatch(export_id, "workflow-1")

    # Act
    moved = export_store.record_redispatch(export_id, "workflow-1", "workflow-2")
    refused = export_store.record_redispatch(export_id, "workflow-1", "workflow-3")

    # Assert
    assert (moved, refused) == (RecordResult.APPLIED, RecordResult.DUPLICATE)
    assert export_store.get(export_id).workflow_id == "workflow-2"


def test_a_redispatch_of_a_finished_export_moves_nothing(export_store: ExportStore) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_dispatch(export_id, "workflow-1")
    export_store.record_outcome(export_id, _SUCCEEDED)

    # Act
    result = export_store.record_redispatch(export_id, "workflow-1", "workflow-2")

    # Assert
    assert (result, export_store.get(export_id).workflow_id) == (
        RecordResult.DUPLICATE,
        "workflow-1",
    )


def test_a_dispatch_to_a_workflow_id_holding_the_nul_character_is_refused(
    export_store: ExportStore,
) -> None:
    # Arrange
    export_id = _submit(export_store)

    # Act
    with pytest.raises(NulCharacterError):
        export_store.record_dispatch(export_id, "workflow\x00name")

    # Assert
    assert export_store.get(export_id).workflow_id is None


def test_a_redispatch_to_a_workflow_id_holding_the_nul_character_is_refused(
    export_store: ExportStore,
) -> None:
    # Arrange
    export_id = _submit(export_store)
    export_store.record_dispatch(export_id, "workflow-1")

    # Act
    with pytest.raises(NulCharacterError):
        export_store.record_redispatch(export_id, "workflow-1", "workflow\x00name")

    # Assert
    assert export_store.get(export_id).workflow_id == "workflow-1"


def test_the_pending_dispatches_are_the_exports_with_no_outcome_in_submission_order(
    export_store: ExportStore,
) -> None:
    # Arrange
    first = _submit(export_store)
    finished = _submit(export_store)
    running = _submit(export_store)
    export_store.record_dispatch(running, "workflow-1")
    export_store.mark_running(running)
    export_store.record_outcome(finished, _SUCCEEDED)

    # Act
    pending = export_store.list_pending_dispatches()

    # Assert
    assert [(found.export_id, found.workflow_id) for found in pending] == [
        (first, None),
        (running, "workflow-1"),
    ]


@pytest.mark.parametrize(
    "write",
    [
        lambda export_store: export_store.get("nope"),
        lambda export_store: export_store.mark_running("nope"),
        lambda export_store: export_store.mark_cancelled("nope"),
        lambda export_store: export_store.record_outcome("nope", _SUCCEEDED),
        lambda export_store: export_store.record_dispatch("nope", "workflow-1"),
        lambda export_store: export_store.record_redispatch("nope", "workflow-1", "workflow-2"),
    ],
    ids=[
        "get",
        "mark_running",
        "mark_cancelled",
        "record_outcome",
        "record_dispatch",
        "record_redispatch",
    ],
)
def test_a_call_naming_an_export_nobody_submitted_is_refused(
    export_store: ExportStore, write: Callable[[ExportStore], object]
) -> None:
    # Act / Assert
    with pytest.raises(ExportNotFoundError):
        write(export_store)
