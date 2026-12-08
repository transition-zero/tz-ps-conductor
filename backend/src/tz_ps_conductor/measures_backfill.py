"""The measures backfill: a version stored before its framework declared a measure gains
it, worked out from that stored version in a solve process, with no solve."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Iterator
from enum import StrEnum
from typing import NamedTuple

from tz_ps_datawarehouse import NetworkWarehouse, VersionNotFoundError, Warehouse
from tz_ps_models import (
    Measure,
    MeasureFailure,
    NetworkKey,
    RunValueKind,
    VersionId,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
    MeasuresWritten,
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

_ROUNDS = 2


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
    framework: str | None = None,
) -> MeasureStatus:
    """Both lists from one read, so a measure is in at most one of them. ``framework`` is
    the version's, where the caller has read it already."""
    unheld = _read_unheld_measures(networks, key, version, solvers, framework)
    return MeasureStatus(unheld.list_missing(), unheld.list_failed())


def list_missing_measures(
    networks: NetworkWarehouse, key: NetworkKey, version: VersionId, solvers: SolverRegistry
) -> list[str]:
    """The measures the version's framework declares that the version does not hold, but
    for those ``list_failed_measures`` answers. None on a warehouse that keeps no run
    values, or for a framework whose solver cannot work them out here, such as Calliope in
    an app that ships without it: no backfill could add them, so they are never reported
    as still being computed."""
    return _read_unheld_measures(networks, key, version, solvers).list_missing()


def list_failed_measures(
    networks: NetworkWarehouse, key: NetworkKey, version: VersionId, solvers: SolverRegistry
) -> list[MeasureFailure]:
    """The measures the version does not hold that a backfill could not work out under the
    current retry key. None where ``list_missing_measures`` answers none for want of a
    solver that can work them out."""
    return _read_unheld_measures(networks, key, version, solvers).list_failed()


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
    retry_key = _build_retry_key(writer, declared)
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


def _build_retry_key(writer: MeasuresWriter, declared: tuple[Measure, ...]) -> str:
    encoded = json.dumps(
        [measure.serialize() for measure in declared], sort_keys=True, separators=(",", ":")
    )
    digest = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
    return f"{writer.measures_revision}:sha256:{digest}"


class _VersionsFilled(NamedTuple):
    written: list[str]
    failure: str | None
    move_reason: str | None
    """Why a version moved under the write, which another round retries."""


_NOTHING_LEFT_TO_FILL = _VersionsFilled([], None, None)


def _build_failure_text(failure: Exception) -> str:
    return f"{type(failure).__name__}: {failure}"


class MeasuresBackfill:
    """``tz_ps_ports.MeasuresSteps`` over the versions ``warehouse`` holds."""

    def __init__(
        self, warehouse: Warehouse, solvers: SolverRegistry, handovers: HandoverSpace
    ) -> None:
        self._networks = warehouse.networks
        self._projects = warehouse.projects
        self._solvers = solvers
        self._handovers = handovers

    def list_networks_missing_measures(self) -> list[tuple[str, str]]:
        if not self._networks.keeps_run_values:
            return []
        return [
            (key.project, key.name)
            for key in iterate_network_keys(self._projects)
            if self._is_missing_any(key)
        ]

    def write_missing_measures(self, project: str, name: str) -> MeasuresWritten:
        key = NetworkKey(project=project, name=name)
        with set_log_context(job=f"measures:{project}/{name}"):
            try:
                written, failure = self._write_missing_measures(key)
                return MeasuresWritten(project, name, written, failure)
            except Exception as failure:
                logger.exception("could not add the missing measures of network %r", name)
                return MeasuresWritten(project, name, (), _build_failure_text(failure))

    def _write_missing_measures(self, key: NetworkKey) -> tuple[tuple[str, ...], str | None]:
        """What the network's versions gained, each measure once, and why a version could
        not be filled."""
        rounds = list(self._iterate_rounds(key))
        written = dict.fromkeys(name for outcome in rounds for name in outcome.written)
        failure = next((outcome.failure for outcome in rounds if outcome.failure), None)
        return tuple(written), failure or rounds[-1].move_reason

    def _iterate_rounds(self, key: NetworkKey) -> Iterator[_VersionsFilled]:
        """A second round runs only where a version moved under the write: where one
        version is kept, a save that keeps its values moves them to a fresh version id
        while they are worked out, and the second round finds that version. The last
        round's ``move_reason`` is the network's."""
        filled: set[VersionId] = set()
        for _ in range(_ROUNDS):
            wanted = self._list_versions_to_fill(key, filled)
            if not wanted:
                yield _NOTHING_LEFT_TO_FILL
                return
            filled.update(wanted)
            outcome = self._write_measures_of_versions(key, wanted)
            yield outcome
            if not outcome.move_reason:
                return

    def _list_versions_to_fill(self, key: NetworkKey, filled: set[VersionId]) -> list[VersionId]:
        return [
            version
            for version in list_succeeded_version_ids(self._networks, key)
            if version not in filled
        ]

    def _write_measures_of_versions(
        self, key: NetworkKey, versions: list[VersionId]
    ) -> _VersionsFilled:
        """One version no read can reach must not cost the network its other versions, and
        the next pass reaches that one again."""
        written: list[str] = []
        failure: str | None = None
        move_reason: str | None = None
        for version in versions:
            try:
                written.extend(self._write_measures_of_version(key, version))
            except VersionNotFoundError as held:
                logger.info("version %s of network %r moved; trying again", version, key.name)
                move_reason = move_reason or _build_failure_text(held)
            except Exception as held:
                logger.warning(
                    "could not add the missing measures of version %s of network %r",
                    version,
                    key.name,
                    exc_info=True,
                )
                failure = failure or _build_failure_text(held)
        return _VersionsFilled(written, failure, move_reason)

    def _write_measures_of_version(self, key: NetworkKey, version: VersionId) -> tuple[str, ...]:
        unheld = _read_unheld_measures(self._networks, key, version, self._solvers)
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
        framework = self._networks.get_record(key, version_id=version).framework_name
        solver = self._solvers.get_solver(framework)
        if not isinstance(solver, MeasuresWriter):
            raise MeasuresNotWorkedOutError(framework)
        work_id = build_measures_work_id(key, version)
        handover = self._handovers.build_measures_handover(work_id)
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

    def _is_missing_any(self, key: NetworkKey) -> bool:
        """False for a network no read can reach, which the backfill cannot fill either.
        One version the read refuses must not hide the measures another version is
        missing, so each version is read on its own."""
        try:
            versions = list_succeeded_version_ids(self._networks, key)
        except Exception:
            logger.warning("could not list the versions of network %r", key.name, exc_info=True)
            return False
        return any(self._is_missing_in(key, version) for version in versions)

    def _is_missing_in(self, key: NetworkKey, version: VersionId) -> bool:
        try:
            return bool(list_missing_measures(self._networks, key, version, self._solvers))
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
