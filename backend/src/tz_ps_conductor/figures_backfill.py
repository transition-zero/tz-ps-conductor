"""The figures filling job: a version stored before its framework provided a figure, or
one whose write could not work it out, gains it here (#2801, decision 5)."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import NamedTuple

from tz_ps_datawarehouse import RunValuesNotKeptError, Warehouse, build_document_with_figures
from tz_ps_expressions import (
    build_figure_key,
    find_stored_figure,
    list_framework_figures,
)
from tz_ps_models import Figure, NetworkKey, NetworkRecord, NetworkStatus, VersionId
from tz_ps_models.run_values import RunValueKind
from tz_ps_models.values import MetadataValue
from tz_ps_ports import ScheduledJob, UnknownScheduledJobError, set_log_context

from tz_ps_conductor.derived_value_results import read_version_series
from tz_ps_conductor.network_walk import iterate_network_keys, list_version_ids
from tz_ps_conductor.series_patch import SeriesStagingSpace

logger = logging.getLogger(__name__)

FIGURES_JOB = ScheduledJob("write-missing-figures", "0 */5 * * * *", is_due_at_start=True)


class FiguresWritten(NamedTuple):
    project: str
    name: str
    figure_count: int
    """How many figures the network's versions gained; 0 when they lacked none, or on a
    failure."""
    failure: str | None = None


@dataclass(frozen=True)
class _ComputedMeasures:
    """Which measures a version's run values hold, and whether the read could say. A read
    that failed knows nothing, so a figure over a measure is left for the next pass rather
    than marked under its own hash, which no later pass would revisit."""

    computed: frozenset[str]
    are_known: bool


def _holds_a_value(held: str) -> bool:
    stored = find_stored_figure(held)
    return stored is not None and stored.value is not None


class FiguresBackfill:
    """Reads each version through the warehouse, as a page does, and stores what it works
    out with ``write_figures``, which keeps the version's id."""

    def __init__(self, warehouse: Warehouse, staging_space: SeriesStagingSpace) -> None:
        self._networks = warehouse.networks
        self._projects = warehouse.projects
        self._staging_space = staging_space
        self._attempted: set[NetworkKey] = set()
        """Every network a part already tried in this process, which the walk leaves out,
        so one network no write can fill does not hold up every other network. A walk that
        finds nothing left clears it, so a failed network is tried again after that."""

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [FIGURES_JOB]

    def run_scheduled_job(self, name: str) -> bool:
        if name != FIGURES_JOB.name:
            raise UnknownScheduledJobError(name)
        return self._write_figures_of_next_network()

    def find_next_network_missing_figures(self) -> NetworkKey | None:
        return next(
            (
                key
                for key in iterate_network_keys(self._projects)
                if key not in self._attempted and self._is_missing_any(key)
            ),
            None,
        )

    def _write_figures_of_next_network(self) -> bool:
        found = self.find_next_network_missing_figures()
        if found is None:
            self._attempted.clear()
            return False
        self._attempted.add(found)
        self.write_missing_figures(found.project, found.name)
        return True

    def write_missing_figures(self, project: str, name: str) -> FiguresWritten:
        key = NetworkKey(project=project, name=name)
        with set_log_context(job=f"figures:{project}/{name}"):
            try:
                filled, failure = self._write_missing_figures(key)
                return FiguresWritten(project, name, filled, failure)
            except Exception as failure:
                logger.exception("could not fill the figures of network %r", name)
                return FiguresWritten(project, name, 0, f"{type(failure).__name__}: {failure}")

    def _write_missing_figures(self, key: NetworkKey) -> tuple[int, str | None]:
        """What the network's versions gained, and the first version that could not be
        filled. One version no read can reach must not cost the network its other
        versions, and the next pass reaches that one again."""
        filled = 0
        failure: str | None = None
        for version in list_version_ids(self._networks, key):
            try:
                filled += len(self._write_figures_of_version(key, version))
            except Exception as held:
                logger.warning(
                    "could not fill the figures of version %s of network %r",
                    version,
                    key.name,
                    exc_info=True,
                )
                failure = failure or f"{type(held).__name__}: {held}"
        return filled, failure

    def _write_figures_of_version(self, key: NetworkKey, version: VersionId) -> Mapping[str, str]:
        """What this version gained. A figure the job cannot work out is stored as "not
        worked out" under its own hash, so the next pass leaves it alone."""
        stored = self._networks.get_document(key, version_id=version)
        wanted = _list_missing_figures(stored.record)
        if not wanted:
            return {}
        record = stored.record
        measures = self._read_computed_measures(key, version)
        built = build_document_with_figures(
            stored.document,
            read_series=lambda selection: read_version_series(
                self._networks, self._staging_space, record, selection
            ),
            read_run_values=lambda query: self._networks.read_run_values(
                key, query, version_id=version
            ),
            fills_results=record.version.status is NetworkStatus.SUCCEEDED,
            limits=self._staging_space.limits,
            computed_measures=measures.computed,
        )
        figures = {
            build_figure_key(figure.name): held
            for figure in wanted
            if isinstance(
                held := (built.get("metadata") or {}).get(build_figure_key(figure.name)), str
            )
            if measures.are_known or _holds_a_value(held)
        }
        self._networks.write_figures(key, figures, version_id=version)
        return figures

    def _read_computed_measures(self, key: NetworkKey, version: VersionId) -> _ComputedMeasures:
        """Each measure the version's run values hold. A figure over a measure outside this
        set reads nothing, and must store no number for it."""
        try:
            held = self._networks.list_run_value_names(key, version_id=version)
        except RunValuesNotKeptError:
            return _ComputedMeasures(frozenset(), are_known=True)
        except Exception:
            # The read failed, which says nothing about what the version holds: this must
            # not cost the version its other figures, and must mark none of them either.
            logger.warning(
                "could not read which measures version %s of network %r holds",
                version,
                key.name,
                exc_info=True,
            )
            return _ComputedMeasures(frozenset(), are_known=False)
        return _ComputedMeasures(
            frozenset(name.name for name in held if name.kind is RunValueKind.MEASURE),
            are_known=True,
        )

    def _is_missing_any(self, key: NetworkKey) -> bool:
        """False for a network no read can reach, which the job cannot fill either. One
        version the read refuses must not hide the figures another version is missing, so
        each version is read on its own."""
        try:
            versions = list_version_ids(self._networks, key)
        except Exception:
            logger.warning("could not list the versions of network %r", key.name, exc_info=True)
            return False
        return any(self._is_missing_in(key, version) for version in versions)

    def _is_missing_in(self, key: NetworkKey, version: VersionId) -> bool:
        try:
            return bool(_list_missing_figures(self._networks.get_record(key, version_id=version)))
        except Exception:
            logger.warning(
                "could not read which figures version %s of network %r holds",
                version,
                key.name,
                exc_info=True,
            )
            return False


def _list_missing_figures(record: NetworkRecord) -> list[Figure]:
    """Each figure the version's framework provides that the version answers with neither
    a value nor the marker of its own expression.

    A result figure of a version with no successful solve is left out: the job stores
    nothing for one, so listing it would leave the network to be read again on every pass.
    """
    fills_results = record.version.status is NetworkStatus.SUCCEEDED
    return [
        figure
        for figure in list_framework_figures(record.framework_name)
        if fills_results or not figure.is_result_figure
        if _is_missing(record.metadata.get(build_figure_key(figure.name)), figure)
    ]


def _is_missing(held: MetadataValue | None, figure: Figure) -> bool:
    """A marker a write left because it held no reader for the figure's inputs counts as
    missing: this job holds both readers, so it is the pass that answers it."""
    if not isinstance(held, str):
        return True
    stored = find_stored_figure(held, is_grouped=figure.is_grouped)
    if stored is None or stored.is_fillable:
        return True
    return stored.definition_hash != figure.hash_definition()
