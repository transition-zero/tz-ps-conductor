"""The measures backfill: a run solved before its framework declared a measure gains it,
worked out from the run's stored version in a solve process, with no solve."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Iterator
from enum import StrEnum
from typing import NamedTuple

from tz_ps_datawarehouse import NetworkWarehouse, VersionNotFoundError
from tz_ps_models import (
    JobStatus,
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
    Runner,
    RunWroteNoResultsError,
    SolverRegistry,
    UnknownSolverError,
)

from tz_ps_conductor.errors import MeasuresNotWorkedOutError

logger = logging.getLogger(__name__)

_PAGE = 200


class UnavailableMeasureReason(StrEnum):
    """Why a run holds no values of a measure it lacks and no backfill is still to add.
    A client matches on the value, so a member's value never changes."""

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


class MeasuresBackfill:
    """``tz_ps_ports.MeasuresSteps`` for the runs ``runner`` holds."""

    def __init__(self, runner: Runner, solvers: SolverRegistry, handovers: HandoverSpace) -> None:
        self._runner = runner
        self._networks = runner.networks
        self._solvers = solvers
        self._handovers = handovers

    def list_runs_missing_measures(self) -> list[str]:
        if not self._networks.keeps_run_values:
            return []
        return [run_id for run_id in self._iterate_succeeded_runs() if self._is_missing_any(run_id)]

    def write_missing_measures(self, run_id: str) -> MeasuresWritten:
        with set_log_context(run=run_id):
            try:
                return self._write_missing_measures(run_id)
            except Exception as failure:
                logger.exception("could not add the missing measures of run %r", run_id)
                return MeasuresWritten(run_id, (), f"{type(failure).__name__}: {failure}")

    def _write_missing_measures(self, run_id: str) -> MeasuresWritten:
        # Where only one version is kept, a save that keeps the run's values moves them to a
        # fresh version id while they are worked out; the second try finds that version.
        try:
            return self._write_missing_measures_at_results_version(run_id)
        except VersionNotFoundError:
            logger.info("the version holding run %r's values moved; trying again", run_id)
            return self._write_missing_measures_at_results_version(run_id)

    def _write_missing_measures_at_results_version(self, run_id: str) -> MeasuresWritten:
        try:
            key, version = self._runner.get_authored_version(run_id)
        except RunWroteNoResultsError:
            logger.info("run %r wrote no results, so it has no measures to add", run_id)
            return MeasuresWritten(run_id, ())
        unheld = _read_unheld_measures(self._networks, key, version, self._solvers)
        missing = unheld.list_missing()
        if not missing:
            return MeasuresWritten(run_id, ())
        try:
            self._write_measures(run_id, key, version, missing)
        except VersionNotFoundError:
            raise
        except Exception as failure:
            logger.exception("could not work out the measures %s of run %r", missing, run_id)
            reason = f"{type(failure).__name__}: {failure}"
            self._networks.record_measure_failures(
                key,
                [MeasureFailure(measure, reason, unheld.retry_key) for measure in missing],
                version_id=version,
            )
            return MeasuresWritten(run_id, (), reason)
        logger.info("run %r gained the measures %s", run_id, ", ".join(missing))
        return MeasuresWritten(run_id, tuple(missing))

    def _write_measures(
        self, run_id: str, key: NetworkKey, version: VersionId, missing: list[str]
    ) -> None:
        framework = self._networks.get_record(key, version_id=version).framework_name
        solver = self._solvers.get_solver(framework)
        if not isinstance(solver, MeasuresWriter):
            raise MeasuresNotWorkedOutError(framework)
        handover = self._handovers.build_measures_handover(run_id)
        written = handover.run_values
        if written is None:
            raise TypeError("a measures handover always names its run values object")
        try:
            self._networks.write_handover(key, handover, version)
            solver.write_measures(
                MeasuresRequest(
                    run_id, frozenset(missing), handover, log_context=build_log_context()
                )
            )
            self._networks.update_run_values(key, written, version_id=version)
        finally:
            handover.discard()

    def _iterate_succeeded_runs(self) -> Iterator[str]:
        offset = 0
        while page := self._runner.list_runs(offset=offset, limit=_PAGE):
            for view in page:
                if view.latest_attempt.status is JobStatus.SUCCEEDED:
                    yield view.run.run_id
            offset += len(page)

    def _is_missing_any(self, run_id: str) -> bool:
        """False for a run whose version cannot be read, which the backfill cannot reach. A
        save that moves the run's values while they are read is looked past once, as
        ``_write_missing_measures`` does."""
        try:
            try:
                return self._is_missing_any_at_results_version(run_id)
            except VersionNotFoundError:
                return self._is_missing_any_at_results_version(run_id)
        except RunWroteNoResultsError:
            return False
        except Exception:
            logger.warning("could not read which measures run %r holds", run_id, exc_info=True)
            return False

    def _is_missing_any_at_results_version(self, run_id: str) -> bool:
        key, version = self._runner.get_authored_version(run_id)
        return bool(list_missing_measures(self._networks, key, version, self._solvers))
