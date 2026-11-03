"""The measures backfill: a run solved before its framework declared a measure gains it,
worked out from the run's stored version in a solve process, with no solve."""

from __future__ import annotations

import logging
from collections.abc import Iterator

from tz_ps_datawarehouse import NetworkWarehouse
from tz_ps_expressions import list_framework_measures
from tz_ps_models import JobStatus, NetworkKey, RunValueKind, VersionId
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
    MeasuresWritten,
    build_log_context,
    set_log_context,
)
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry

logger = logging.getLogger(__name__)

_PAGE = 200


def list_missing_measures(
    networks: NetworkWarehouse, key: NetworkKey, version: VersionId
) -> list[str]:
    """The measures the version's framework declares that the version does not hold; none
    on a warehouse that keeps no run values, where no measure can be added."""
    if not networks.keeps_run_values:
        return []
    framework = networks.get_record(key, version_id=version).framework_name
    held = {
        held.name
        for held in networks.list_run_value_names(key, version_id=version)
        if held.kind is RunValueKind.MEASURE
    }
    return [
        measure.name for measure in list_framework_measures(framework) if measure.name not in held
    ]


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
        key, version = self._runner.get_authored_version(run_id)
        missing = list_missing_measures(self._networks, key, version)
        if not missing:
            return MeasuresWritten(run_id, ())
        framework = self._networks.get_record(key, version_id=version).framework_name
        solver = self._solvers.get_solver(framework)
        if not isinstance(solver, MeasuresWriter):
            return MeasuresWritten(
                run_id, (), f"the {framework} solver cannot work out the measures of a run"
            )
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
        logger.info("run %r gained the measures %s", run_id, ", ".join(missing))
        return MeasuresWritten(run_id, tuple(missing))

    def _iterate_succeeded_runs(self) -> Iterator[str]:
        offset = 0
        while page := self._runner.list_runs(offset=offset, limit=_PAGE):
            for view in page:
                if view.latest_attempt.status is JobStatus.SUCCEEDED:
                    yield view.run.run_id
            offset += len(page)

    def _is_missing_any(self, run_id: str) -> bool:
        """False for a run whose version cannot be read, which the backfill cannot reach."""
        try:
            key, version = self._runner.get_authored_version(run_id)
            return bool(list_missing_measures(self._networks, key, version))
        except Exception:
            logger.warning("could not read which measures run %r holds", run_id, exc_info=True)
            return False
