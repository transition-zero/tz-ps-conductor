"""The measures backfill: a version stored before its framework declared a measure gains
it, worked out from that stored version in a solve process, with no solve."""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections.abc import Iterator
from dataclasses import dataclass
from enum import StrEnum
from typing import Final, NamedTuple
from uuid import uuid4

from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    VersionNotFoundError,
    Warehouse,
)
from tz_ps_models import (
    Measure,
    MeasureFailure,
    NetworkKey,
    RunValueKind,
    VersionId,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_ports import (
    MAX_PARTS_PER_FIRING,
    MeasuresRequest,
    MeasuresWriter,
    ScheduledJob,
    UnknownScheduledJobError,
    build_log_context,
    set_log_context,
)
from tz_ps_runner import (
    HandoverSpace,
    SolverRegistry,
    UnknownSolverError,
    build_measures_work_id,
)

from tz_ps_conductor.errors import MeasuresNotWorkedOutError
from tz_ps_conductor.network_walk import iterate_network_keys, list_succeeded_version_ids

logger = logging.getLogger(__name__)

MEASURES_JOB = ScheduledJob("write-missing-measures", "0 */5 * * * *", is_due_at_start=True)

FIRING_SECONDS: Final = 120.0
"""How long one firing of the measures job works for. A part is solve-sized, so the part
limit alone lets a firing hold the queue's one slot for far longer than its cron interval."""


def build_measures_retry_token() -> str:
    """A recorded failure carries the token of the process that recorded it, so a token the
    composition root builds at start makes every earlier failure stop matching. Two tokens
    are compared for equality alone, never ordered."""
    return uuid4().hex


class UnavailableMeasureReason(StrEnum):
    """Why a version holds no values of a measure it lacks and no backfill is still to
    add. A client matches on the value, so a member's value never changes."""

    BACKFILL_FAILED = "backfill-failed"


class MeasureStatus(NamedTuple):
    computing: list[str]
    failed: list[MeasureFailure]


def read_measure_status(
    networks: NetworkWarehouse,
    key: NetworkKey,
    version: VersionId,
    solvers: SolverRegistry,
    *,
    retry_token: str,
    framework: str | None = None,
) -> MeasureStatus:
    """Both lists from one read, so a measure is in at most one of them. ``framework`` is
    the version's, where the caller has read it already. ``retry_token`` is the process's
    own, from the composition root, so this read answers what the job answers."""
    unheld = _read_unheld_measures(networks, key, version, solvers, retry_token, framework)
    return MeasureStatus(unheld.list_missing(), unheld.list_failed())


def list_missing_measures(
    networks: NetworkWarehouse,
    key: NetworkKey,
    version: VersionId,
    solvers: SolverRegistry,
    *,
    retry_token: str,
) -> list[str]:
    """The measures the version's framework declares that the version does not hold, but
    for those ``list_failed_measures`` answers. None on a warehouse that keeps no run
    values, or for a framework whose solver cannot work them out here, such as Calliope in
    an app that ships without it: no backfill could add them, so they are never reported
    as still being computed."""
    return _read_unheld_measures(networks, key, version, solvers, retry_token).list_missing()


def list_failed_measures(
    networks: NetworkWarehouse,
    key: NetworkKey,
    version: VersionId,
    solvers: SolverRegistry,
    *,
    retry_token: str,
) -> list[MeasureFailure]:
    """The measures the version does not hold that a backfill could not work out under the
    current retry key. None where ``list_missing_measures`` answers none for want of a
    solver that can work them out."""
    return _read_unheld_measures(networks, key, version, solvers, retry_token).list_failed()


class _UnheldMeasures(NamedTuple):
    names: list[str]
    failed: dict[str, MeasureFailure]
    retry_key: str

    def list_missing(self) -> list[str]:
        return [measure for measure in self.names if measure not in self.failed]

    def list_failed(self) -> list[MeasureFailure]:
        return [self.failed[measure] for measure in sorted(self.names) if measure in self.failed]


def _read_unheld_measures(
    networks: NetworkWarehouse,
    key: NetworkKey,
    version: VersionId,
    solvers: SolverRegistry,
    retry_token: str,
    framework: str | None = None,
) -> _UnheldMeasures:
    if not networks.keeps_run_values:
        return _UnheldMeasures([], {}, "")
    if framework is None:
        framework = networks.get_record(key, version_id=version).framework_name
    writer = _find_measures_writer(solvers, framework)
    if writer is None:
        return _UnheldMeasures([], {}, "")
    declared = get_framework_or_fallback(framework).measures
    retry_key = _build_retry_key(writer, declared, retry_token)
    held = {
        held.name
        for held in networks.list_run_value_names(key, version_id=version)
        if held.kind is RunValueKind.MEASURE
    }
    failed = {
        failure.measure: failure
        for failure in networks.list_measure_failures(key, version_id=version)
        if failure.retry_key == retry_key
    }
    unheld = [measure.name for measure in declared if measure.name not in held]
    return _UnheldMeasures(unheld, failed, retry_key)


def _find_measures_writer(solvers: SolverRegistry, framework: str) -> MeasuresWriter | None:
    try:
        solver = solvers.get_solver(framework)
    except UnknownSolverError:
        return None
    if isinstance(solver, MeasuresWriter) and solver.measures_revision and solver.is_provisioned():
        return solver
    return None


def _build_retry_key(
    writer: MeasuresWriter, declared: tuple[Measure, ...], retry_token: str
) -> str:
    encoded = json.dumps(
        [measure.serialize() for measure in declared], sort_keys=True, separators=(",", ":")
    )
    digest = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
    return f"{writer.measures_revision}:{retry_token}:sha256:{digest}"


@dataclass(frozen=True)
class MissingMeasures:
    key: NetworkKey
    version: VersionId


def _build_failure_text(failure: Exception) -> str:
    return f"{type(failure).__name__}: {failure}"


def _build_measures_log_name(found: MissingMeasures) -> str:
    """The log context the spawned process inherits, so its lines name the version it
    works on."""
    return f"measures:{found.key.project}/{found.key.name}@{found.version}"


def _log_a_deleted_version(found: MissingMeasures) -> None:
    logger.info(
        "version %s of network %r is gone; the part starts no process",
        found.version,
        found.key.name,
    )


def _log_a_moved_version(found: MissingMeasures) -> None:
    logger.info(
        "version %s of network %r moved; the next part fills it", found.version, found.key.name
    )


def _log_an_unfilled_version(found: MissingMeasures) -> None:
    logger.warning(
        "could not add the missing measures of version %s of network %r",
        found.version,
        found.key.name,
        exc_info=True,
    )


class MeasuresBackfill:
    """``tz_ps_ports.ScheduledJobs`` over the versions ``warehouse`` holds."""

    def __init__(
        self,
        warehouse: Warehouse,
        solvers: SolverRegistry,
        handovers: HandoverSpace,
        retry_token: str,
    ) -> None:
        self._networks = warehouse.networks
        self._projects = warehouse.projects
        self._solvers = solvers
        self._handovers = handovers
        self._retry_token = retry_token
        self._firing_ends_at: float | None = None
        self._firing_parts = 0
        self._attempted: set[MissingMeasures] = set()
        """Every version a part already tried in this process, which the walk leaves out,
        so one version no write can fill does not hold up every other version. A walk that
        finds nothing left clears it, so a failed version is tried again after that."""

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [MEASURES_JOB]

    def run_scheduled_job(self, name: str) -> bool:
        if name != MEASURES_JOB.name:
            raise UnknownScheduledJobError(name)
        with set_log_context(job=MEASURES_JOB.name):
            try:
                return self._write_measures_of_next_version()
            except BaseException:
                # The window would stay open, and the next firing would find it spent and
                # lose its five minutes.
                self._firing_ends_at = None
                raise

    def find_next_version_missing_measures(self) -> MissingMeasures | None:
        if not self._networks.keeps_run_values:
            return None
        return next(
            (
                found
                for key in iterate_network_keys(self._projects)
                for found in self._iterate_missing_in(key)
            ),
            None,
        )

    def _write_measures_of_next_version(self) -> bool:
        if self._is_the_firing_spent():
            return False
        found = self.find_next_version_missing_measures()
        if found is None:
            self._firing_ends_at = None
            self._attempted.clear()
            return False
        self._attempted.add(found)
        self._write_measures_of(found)
        self._record_the_part()
        return True

    def _record_the_part(self) -> None:
        """A firing that runs MAX_PARTS_PER_FIRING parts ends with no part answering False,
        so the window is closed here; the next firing opens one of its own instead of
        finding this one spent and ending at once."""
        self._firing_parts += 1
        if self._firing_parts >= MAX_PARTS_PER_FIRING:
            self._firing_ends_at = None

    def _is_the_firing_spent(self) -> bool:
        """The firing's first part opens the window and the part that answers False closes it,
        so the next firing gets a window of its own."""
        if self._firing_ends_at is None:
            self._firing_ends_at = time.monotonic() + FIRING_SECONDS
            self._firing_parts = 0
            return False
        if time.monotonic() < self._firing_ends_at:
            return False
        self._firing_ends_at = None
        return True

    def _write_measures_of(self, found: MissingMeasures) -> None:
        """A version that moved under the write keeps its measures: the save gives them a
        fresh version id, which the next part finds and fills."""
        with set_log_context(job=_build_measures_log_name(found)):
            try:
                if self._is_still_stored(found):
                    self._write_measures_of_version(found.key, found.version)
            except VersionNotFoundError:
                _log_a_moved_version(found)
            except Exception:
                _log_an_unfilled_version(found)

    def _is_still_stored(self, found: MissingMeasures) -> bool:
        """A delete lands between the walk's read and the part. Without this check the
        measures read raises for the deleted version, which logs a warning and a traceback
        for ordinary work."""
        try:
            self._networks.get_record(found.key, version_id=found.version)
        except (NetworkNotFoundError, VersionNotFoundError):
            _log_a_deleted_version(found)
            return False
        return True

    def _iterate_missing_in(self, key: NetworkKey) -> Iterator[MissingMeasures]:
        """A network no read can reach is left out, and a later part reaches it again. One
        version the read refuses must not hide the measures another version is missing, so
        each version is read on its own."""
        try:
            versions = list_succeeded_version_ids(self._networks, key)
        except Exception:
            logger.warning("could not list the versions of network %r", key.name, exc_info=True)
            return
        for version in versions:
            found = MissingMeasures(key, version)
            if found not in self._attempted and self._is_missing_in(key, version):
                yield found

    def _write_measures_of_version(self, key: NetworkKey, version: VersionId) -> tuple[str, ...]:
        unheld = _read_unheld_measures(
            self._networks, key, version, self._solvers, self._retry_token
        )
        missing = unheld.list_missing()
        if not missing:
            return ()
        try:
            self._write_measures(key, version, missing)
        except VersionNotFoundError:
            # The version moved under the write, so the failure belongs to no version.
            raise
        except Exception as failure:
            logger.exception(
                "could not work out the measures %s of version %s of network %r",
                missing,
                version,
                key.name,
            )
            self._networks.record_measure_failures(
                key,
                [
                    MeasureFailure(measure, _build_failure_text(failure), unheld.retry_key)
                    for measure in missing
                ],
                version_id=version,
            )
            raise
        logger.info(
            "version %s of network %r gained the measures %s",
            version,
            key.name,
            ", ".join(missing),
        )
        return tuple(missing)

    def _write_measures(self, key: NetworkKey, version: VersionId, missing: list[str]) -> None:
        record = self._networks.get_record(key, version_id=version)
        framework = record.framework_name
        solver = self._solvers.get_solver(framework)
        if not isinstance(solver, MeasuresWriter):
            raise MeasuresNotWorkedOutError(framework)
        work_id = build_measures_work_id(key, version)
        handover = self._handovers.build_measures_handover(
            work_id, holds_a_dimension=bool(record.dimensions)
        )
        written = handover.run_values
        if written is None:
            raise TypeError("a measures handover always names its run values object")
        try:
            self._networks.write_handover(key, handover, version)
            solver.write_measures(
                MeasuresRequest(
                    work_id, frozenset(missing), handover, log_context=build_log_context()
                )
            )
            self._networks.update_run_values(key, written, version_id=version)
        finally:
            handover.discard()

    def _is_missing_in(self, key: NetworkKey, version: VersionId) -> bool:
        try:
            return bool(
                list_missing_measures(
                    self._networks, key, version, self._solvers, retry_token=self._retry_token
                )
            )
        except VersionNotFoundError:
            # A read a save interrupted says nothing about what the version holds.
            return True
        except Exception:
            logger.warning(
                "could not read which measures version %s of network %r holds",
                version,
                key.name,
                exc_info=True,
            )
            return False
