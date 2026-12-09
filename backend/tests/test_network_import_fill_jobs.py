from __future__ import annotations

from types import SimpleNamespace

import pytest
from tz_ps_models import (
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    RecordResult,
    VersionId,
)

from tests.support.job_submitters import RecordingJobSubmitter
from tz_ps_conductor.network_imports import NetworkImports
from tz_ps_conductor.query_answers import QUERY_ANSWERS_JOB, SERIES_AGGREGATES_JOB

_REQUEST = ImportRequest(
    project="acme",
    name="iberia",
    framework="PyPSA",
    format="pypsa-netcdf",
    file_name="iberia.nc",
    staged_file="0123.nc",
)


@pytest.fixture
def jobs() -> RecordingJobSubmitter:
    return RecordingJobSubmitter()


@pytest.fixture
def imports(jobs: RecordingJobSubmitter) -> NetworkImports:
    store = SimpleNamespace(
        get=lambda _: SimpleNamespace(request=_REQUEST),
        record_outcome=lambda *_: RecordResult.APPLIED,
    )
    return NetworkImports(
        projects=SimpleNamespace(),  # type: ignore[arg-type]
        store=store,
        staging=SimpleNamespace(discard=lambda _: None),  # type: ignore[arg-type]
        executor=SimpleNamespace(),
        jobs=jobs,
    )


def test_a_succeeded_import_submits_both_fill_jobs(
    imports: NetworkImports, jobs: RecordingJobSubmitter
) -> None:
    # Arrange
    outcome = ImportOutcome.build_success(VersionId("1"))

    # Act
    imports.record_outcome("import-1", outcome)

    # Assert
    assert jobs.submitted == [QUERY_ANSWERS_JOB, SERIES_AGGREGATES_JOB]


def test_a_failed_import_submits_no_fill_job(
    imports: NetworkImports, jobs: RecordingJobSubmitter
) -> None:
    # Arrange
    outcome = ImportOutcome.build_failure(ImportFailureReason.UNKNOWN, "no network in the file")

    # Act
    imports.record_outcome("import-1", outcome)

    # Assert
    assert jobs.submitted == []
