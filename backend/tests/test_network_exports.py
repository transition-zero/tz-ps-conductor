"""``NetworkExports``: the export job's submit and its steps, with the file written in a
process of its own."""

from __future__ import annotations

import shutil
from dataclasses import dataclass, field, replace
from pathlib import Path

import pypsa
import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_datawarehouse import NetworkNotFoundError, StorageConfig
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    ExportRequest,
    ExportStatus,
    FailureReason,
    Framework,
    ObjectKey,
    VersionId,
)
from tz_ps_models.network_export import build_unresolved_constraint_problem
from tz_ps_ports import (
    SolveCancellation,
    SolveCancelledError,
    SolveError,
    UnwritableNetworkError,
)
from tz_ps_runner import ExportFileRecord

from tests.support.export_objects import write_export_objects
from tests.support.waits import wait_until
from tz_ps_conductor import Network, NetworkNotSavedError, Project, UnknownExportFormatError
from tz_ps_conductor.dependencies import build_network_exports, get_config, get_object_store
from tz_ps_conductor.errors import ExportFinishedError
from tz_ps_conductor.export_space import EXPORT_PREFIX, ExportSpace
from tz_ps_conductor.network_exports import NetworkExports

_FIXTURE = Path(__file__).parent / "fixtures" / "example_3.nc"
_PYPSA_NETCDF = "pypsa-netcdf"


@dataclass
class _HeldExports:
    export_ids: list[str] = field(default_factory=list)
    cancelled: list[str] = field(default_factory=list)

    def submit_export(self, export_id: str) -> None:
        self.export_ids.append(export_id)

    def cancel_export(self, export_id: str) -> None:
        self.cancelled.append(export_id)


class _RefusingSpace(ExportSpace):
    """On Windows a delete of an input file the export process holds open raises this."""

    def discard_objects(self, export_id: str) -> None:
        raise PermissionError(13, "another process holds the file open")


class _RefusingExecutor:
    def submit_export(self, export_id: str) -> None:
        raise RuntimeError("the queue is down")

    def cancel_export(self, export_id: str) -> None:
        raise RuntimeError("the queue is down")


@dataclass
class _FailingExporter:
    failure: Exception

    def write_file(self, record: ExportFileRecord, cancellation: SolveCancellation) -> None:
        raise self.failure


@pytest.fixture
def held() -> _HeldExports:
    return _HeldExports()


@pytest.fixture
def exports(held: _HeldExports) -> NetworkExports:
    return build_network_exports(held)


@pytest.fixture
def iberia() -> VersionId:
    project = Project.create("acme")
    return project.import_network(
        "iberia", _FIXTURE, file_format=_PYPSA_NETCDF, title="first", import_id="import-1"
    ).version_id


def _read_the_file(key: ObjectKey, directory: Path) -> pypsa.Network:
    path = directory / "exported.nc"
    with get_object_store().open_for_read_seekable(key) as source, path.open("wb") as target:
        shutil.copyfileobj(source, target)
    return pypsa.Network(str(path))


def _run_the_write(exports: NetworkExports, export_id: str) -> None:
    exports.mark_running(export_id)
    outcome = exports.write_export_file(export_id)
    assert outcome is not None, "the write was cancelled"
    exports.record_outcome(export_id, outcome)


def _write_the_file_uncancelled(exports: NetworkExports, export_id: str) -> ExportOutcome:
    outcome = exports.write_export_file(export_id)
    assert outcome is not None, "the write was cancelled"
    return outcome


def test_a_submitted_export_names_the_current_version_and_the_file_name(
    exports: NetworkExports, held: _HeldExports, iberia: VersionId
) -> None:
    # Act
    submitted = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF)

    # Assert
    assert submitted.status is ExportStatus.QUEUED
    assert submitted.request == ExportRequest(
        project="acme",
        name="iberia",
        version_id=iberia,
        framework="PyPSA",
        format=_PYPSA_NETCDF,
        file_name="iberia.nc",
    )
    assert held.export_ids == [submitted.export_id]


def test_a_submitted_export_takes_the_file_name_its_caller_gives(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Act
    submitted = exports.submit(
        "acme", "iberia", file_format=_PYPSA_NETCDF, file_name="iberia-2030.nc"
    )

    # Assert
    assert submitted.request.file_name == "iberia-2030.nc"


def test_an_export_writes_a_file_that_pypsa_opens_holding_the_version(
    exports: NetworkExports, iberia: VersionId, tmp_path: Path
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id

    # Act
    _run_the_write(exports, export_id)

    # Assert
    exported = exports.get(export_id)
    assert exported.status is ExportStatus.SUCCEEDED, exported
    assert exported.outcome is not None and exported.outcome.file_key is not None
    written = _read_the_file(exported.outcome.file_key, tmp_path)
    expected = pypsa.Network(str(_FIXTURE))
    assert sorted(written.buses.index) == sorted(expected.buses.index)
    assert sorted(written.generators.index) == sorted(expected.generators.index)
    assert len(written.snapshots) == len(expected.snapshots)


def test_the_recorded_outcome_deletes_the_input_and_keeps_the_file(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id

    # Act
    _run_the_write(exports, export_id)

    # Assert
    outcome = exports.get(export_id).outcome
    assert outcome is not None
    held = list(get_object_store().iterate_keys_under(ObjectKey(f"exports/{export_id}")))
    assert held == [outcome.file_key]


def test_a_succeeded_export_has_its_file_until_the_file_is_deleted(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    _run_the_write(exports, export_id)
    assert exports.has_file(exports.get(export_id)) is True

    # Act
    exports.discard_file(export_id)

    # Assert
    assert exports.has_file(exports.get(export_id)) is False


def test_an_export_that_has_not_recorded_its_outcome_has_no_file(
    exports: NetworkExports, iberia: VersionId
) -> None:
    """The write finishes before the outcome is recorded, so the file is there while the
    export still reads as running."""
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.mark_running(export_id)

    # Act
    _write_the_file_uncancelled(exports, export_id)

    # Assert
    assert get_object_store().exists(ExportSpace(get_object_store()).build_file_key(export_id))
    assert exports.has_file(exports.get(export_id)) is False


def test_a_format_of_another_framework_is_refused_at_submit(
    exports: NetworkExports, register_stub_framework: object
) -> None:
    # Arrange
    framework: Framework = register_stub_framework("acme-framework")  # type: ignore[operator]
    Project.create("acme").save_network(Network("grid", framework), title="first")

    # Act / Assert
    with pytest.raises(UnknownExportFormatError):
        exports.submit("acme", "grid", file_format=_PYPSA_NETCDF)


def test_an_unknown_format_is_refused_at_submit(exports: NetworkExports, iberia: VersionId) -> None:
    with pytest.raises(UnknownExportFormatError):
        exports.submit("acme", "iberia", file_format="nonesuch-netcdf")


def test_a_missing_network_is_refused_at_submit(exports: NetworkExports) -> None:
    Project.create("acme")

    with pytest.raises(NetworkNotFoundError):
        exports.submit("acme", "nowhere", file_format=_PYPSA_NETCDF)


def test_an_export_the_executor_does_not_accept_fails_as_a_dispatch_error(
    held: _HeldExports, iberia: VersionId
) -> None:
    # Arrange
    exports = build_network_exports(_RefusingExecutor())

    # Act
    submitted = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF)

    # Assert
    assert submitted.outcome is not None
    assert submitted.outcome.failure_reason is ExportFailureReason.DISPATCH_ERROR


def _submit_directly(exports: NetworkExports, **changes: object) -> str:
    request = ExportRequest(
        project="acme",
        name="iberia",
        version_id=VersionId("v1"),
        framework="PyPSA",
        format=_PYPSA_NETCDF,
        file_name="iberia.nc",
    )
    return exports.store.submit(request.model_copy(update=changes)).export_id


def test_a_version_gone_before_the_write_fails_the_export_as_version_not_found(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = _submit_directly(exports, version_id=VersionId("no-such-version"))

    # Act
    outcome = _write_the_file_uncancelled(exports, export_id)

    # Assert
    assert outcome.failure_reason is ExportFailureReason.VERSION_NOT_FOUND


def test_a_format_gone_before_the_write_fails_the_export_as_unknown_file_format(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = _submit_directly(exports, version_id=iberia, format="nonesuch-netcdf")

    # Act
    outcome = _write_the_file_uncancelled(exports, export_id)

    # Assert
    assert outcome.failure_reason is ExportFailureReason.UNKNOWN_FILE_FORMAT


@pytest.mark.parametrize(
    ("reason", "expected"),
    [
        ("out_of_memory", ExportFailureReason.OUT_OF_MEMORY),
        ("solver_error", ExportFailureReason.NETWORK_FILE_UNWRITABLE),
    ],
)
def test_a_write_the_process_refuses_fails_with_the_reason_it_gave(
    exports: NetworkExports, iberia: VersionId, reason: str, expected: ExportFailureReason
) -> None:
    # Arrange
    failing = replace(exports, exporter=_FailingExporter(SolveError(FailureReason(reason), "no")))
    export_id = _submit_directly(failing, version_id=iberia)

    # Act
    outcome = _write_the_file_uncancelled(failing, export_id)

    # Assert
    assert (outcome.failure_reason, outcome.detail) == (expected, "no")


def test_a_refused_write_keeps_the_problems_the_writer_located(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    problem = build_unresolved_constraint_problem(
        "ghost", "the constraint does not resolve on Calliope"
    )
    refusal = UnwritableNetworkError((problem,))
    failing = replace(exports, exporter=_FailingExporter(refusal))
    export_id = _submit_directly(failing, version_id=iberia)

    # Act
    outcome = _write_the_file_uncancelled(failing, export_id)

    # Assert
    assert (outcome.failure_reason, outcome.problems) == (
        ExportFailureReason.NETWORK_FILE_UNWRITABLE,
        (problem,),
    )
    assert outcome.detail == str(refusal)


def test_a_refusal_that_located_nothing_keeps_no_problem_and_its_own_words(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    refusal = UnwritableNetworkError(detail="calliope refused the model: no carrier")
    failing = replace(exports, exporter=_FailingExporter(refusal))
    export_id = _submit_directly(failing, version_id=iberia)

    # Act
    outcome = _write_the_file_uncancelled(failing, export_id)

    # Assert
    assert (outcome.failure_reason, outcome.problems) == (
        ExportFailureReason.NETWORK_FILE_UNWRITABLE,
        (),
    )
    assert outcome.detail == "calliope refused the model: no carrier"


def test_a_failure_no_writer_reported_keeps_no_problem(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    failing = replace(exports, exporter=_FailingExporter(RuntimeError("the writer broke")))
    export_id = _submit_directly(failing, version_id=iberia)

    # Act
    outcome = _write_the_file_uncancelled(failing, export_id)

    # Assert
    assert (outcome.failure_reason, outcome.problems) == (ExportFailureReason.UNKNOWN, ())


def _list_objects(export_id: str) -> list[ObjectKey]:
    return list(get_object_store().iterate_keys_under(ObjectKey(f"exports/{export_id}")))


def _export_directory(export_id: str) -> Path:
    return get_config(StorageConfig).object_store_path / EXPORT_PREFIX / export_id


def _list_the_directory(export_id: str) -> list[str]:
    """Reads the disk rather than the store, which never lists a write in flight."""
    directory = _export_directory(export_id)
    if not directory.is_dir():
        return []
    return sorted(path.name for path in directory.rglob("*") if path.is_file())


def _leave_a_part_file(export_id: str) -> None:
    """What a killed export process leaves where it copied the file: the part file its
    ``finally`` never deleted."""
    directory = _export_directory(export_id)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"file.{'a' * 32}.part").write_bytes(b"half the network file")


class _KilledWhileItCopied:
    def write_file(self, record: ExportFileRecord, cancellation: SolveCancellation) -> None:
        _leave_a_part_file(record.export_id)
        raise SolveCancelledError()


def test_a_cancelled_export_reads_cancelled_and_leaves_nothing_in_the_object_store(
    exports: NetworkExports, held: _HeldExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.mark_running(export_id)
    write_export_objects(exports.space, export_id)

    # Act
    cancelled = exports.cancel(export_id)

    # Assert
    assert cancelled.status is ExportStatus.CANCELLED
    assert exports.get(export_id).outcome is None
    assert (held.cancelled, _list_objects(export_id)) == ([export_id], [])


def test_the_outcome_of_a_cancelled_export_is_dropped_with_the_file_it_wrote(
    exports: NetworkExports, iberia: VersionId
) -> None:
    """A write that finished before the cancel landed leaves a file for the outcome step."""
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.mark_running(export_id)
    written = _write_the_file_uncancelled(exports, export_id)
    exports.cancel(export_id)

    # Act
    exports.record_outcome(export_id, written)

    # Assert
    assert exports.get(export_id).status is ExportStatus.CANCELLED
    assert _list_objects(export_id) == []


def test_a_cancelled_export_never_starts_and_its_objects_go(
    exports: NetworkExports, iberia: VersionId
) -> None:
    """A replayed write puts the objects back after the cancel deleted them."""
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.cancel(export_id)
    write_export_objects(exports.space, export_id)

    # Act
    status = exports.mark_running(export_id)

    # Assert
    assert status is ExportStatus.CANCELLED
    assert _list_objects(export_id) == []


def test_a_write_a_cancel_stopped_records_no_outcome_and_leaves_nothing(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    stopped = replace(exports, exporter=_FailingExporter(SolveCancelledError()))
    export_id = stopped.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    stopped.mark_running(export_id)

    # Act
    outcome = stopped.write_export_file(export_id)

    # Assert
    assert outcome is None
    assert _list_objects(export_id) == []


def test_a_write_a_cancel_killed_while_it_copied_leaves_no_part_file(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    killed = replace(exports, exporter=_KilledWhileItCopied())
    export_id = killed.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    killed.mark_running(export_id)

    # Act
    outcome = killed.write_export_file(export_id)

    # Assert
    assert outcome is None
    assert _list_the_directory(export_id) == []


def test_a_cancel_of_an_export_killed_while_it_copied_leaves_no_part_file(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.mark_running(export_id)
    _leave_a_part_file(export_id)

    # Act
    cancelled = exports.cancel(export_id)

    # Assert
    assert cancelled.status is ExportStatus.CANCELLED
    assert _list_the_directory(export_id) == []


def test_a_succeeded_export_is_not_cancelled(exports: NetworkExports, iberia: VersionId) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    _run_the_write(exports, export_id)

    # Act / Assert
    with pytest.raises(ExportFinishedError):
        exports.cancel(export_id)


def test_a_failed_export_is_not_cancelled(exports: NetworkExports, iberia: VersionId) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.record_outcome(
        export_id, ExportOutcome.build_failure(ExportFailureReason.UNKNOWN, "no")
    )

    # Act / Assert
    with pytest.raises(ExportFinishedError):
        exports.cancel(export_id)


def test_an_export_is_cancelled_though_the_executor_refuses_the_cancel(
    iberia: VersionId,
) -> None:
    # Arrange
    exports = build_network_exports(_RefusingExecutor())
    export_id = exports.store.submit(
        ExportRequest(
            project="acme",
            name="iberia",
            version_id=iberia,
            framework="PyPSA",
            format=_PYPSA_NETCDF,
            file_name="iberia.nc",
        )
    ).export_id

    # Act
    cancelled = exports.cancel(export_id)

    # Assert
    assert cancelled.status is ExportStatus.CANCELLED


def test_an_export_is_cancelled_though_the_object_store_refuses_the_delete(
    exports: NetworkExports, iberia: VersionId
) -> None:
    # Arrange
    export_id = exports.submit("acme", "iberia", file_format=_PYPSA_NETCDF).export_id
    exports.mark_running(export_id)
    refusing = replace(exports, space=_RefusingSpace(get_object_store()))

    # Act
    cancelled = refusing.cancel(export_id)

    # Assert
    assert cancelled.status is ExportStatus.CANCELLED


def test_a_network_exports_the_version_it_holds_through_the_shared_runtime(
    iberia: VersionId,
) -> None:
    # Arrange
    network = Project.get("acme").get_network("iberia")
    later = Project.get("acme").get_network("iberia")
    later.description = "a later version"
    later.save(title="second")

    # Act
    submitted = network.export(_PYPSA_NETCDF)

    # Assert
    assert submitted.request.version_id == iberia
    exports = build_network_exports(_HeldExports())
    wait_until(lambda: exports.get(submitted.export_id).outcome is not None, "the export to end")
    assert exports.get(submitted.export_id).status is ExportStatus.SUCCEEDED


def test_a_network_never_saved_is_refused_though_one_of_its_name_is_stored(
    iberia: VersionId,
) -> None:
    # Arrange
    never_saved = Network("iberia", "PyPSA")
    never_saved.project_name = "acme"

    # Act / Assert
    with pytest.raises(NetworkNotSavedError, match="iberia"):
        never_saved.export(_PYPSA_NETCDF)
