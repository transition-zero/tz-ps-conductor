"""The job that fills the store of value-query answers ahead of the user, so a page load
finds a saved panel's answer already there."""

from __future__ import annotations

import logging
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Final

from tz_ps_models import NetworkKey, NetworkRecord, Panel, ValueQuery, VersionId
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import hash_value_query

from tz_ps_conductor.network_walk import iterate_current_network_records
from tz_ps_conductor.project import ProjectFactory

logger = logging.getLogger(__name__)

QUERY_ANSWERS_JOB: Final = "write-missing-query-answers"
SERIES_AGGREGATES_JOB: Final = "write-missing-series-aggregates"


@dataclass(frozen=True)
class MissingAnswer:
    key: NetworkKey
    version_id: VersionId
    digest: str
    query: ValueQuery


class QueryAnswers:
    """``tz_ps_ports.ScheduledJobs`` over the panels of each network's first view."""

    def __init__(self, projects: ProjectFactory) -> None:
        self._projects = projects
        self._warehouse = projects.warehouse
        self._missing: Iterator[MissingAnswer] | None = None

    def find_next_missing_answer(self) -> MissingAnswer | None:
        """The next saved panel whose answer the version does not hold. The walk keeps its
        place between calls, so the parts of one firing cost one pass over the networks and
        not one pass each; ``clear_the_walk`` starts it again."""
        if self._missing is None:
            self._missing = self._iterate_missing_answers()
        return next(self._missing, None)

    def clear_the_walk(self) -> None:
        self._missing = None

    def _iterate_missing_answers(self) -> Iterator[MissingAnswer]:
        for record in iterate_current_network_records(self._warehouse.projects):
            yield from self._iterate_missing_in(record)

    def _iterate_missing_in(self, record: NetworkRecord) -> Iterator[MissingAnswer]:
        for panel in self._list_first_view_panels(record.key):
            found = self._find_missing_answer_of(record, panel)
            if found is not None:
                yield found

    def _list_first_view_panels(self, key: NetworkKey) -> Sequence[Panel]:
        """The first view in the stored tab order, which is the view a page opens on."""
        try:
            views = self._warehouse.views.find(key)
        except Exception:
            logger.warning("could not read the views of network %r", key.name, exc_info=True)
            return ()
        return () if not views else views[0].panels

    def _find_missing_answer_of(self, record: NetworkRecord, panel: Panel) -> MissingAnswer | None:
        if panel.query is None:
            return None
        query = build_value_query(panel.query)
        found = MissingAnswer(record.key, record.version.version_id, hash_value_query(query), query)
        return None if self._holds_answer_for(found) else found

    def _holds_answer_for(self, found: MissingAnswer) -> bool:
        try:
            held = self._warehouse.networks.find_query_answer(
                found.key, found.digest, version_id=found.version_id
            )
        except Exception:
            # A version a save moved under the read says nothing about what it holds.
            logger.warning(
                "could not read the stored answers of network %r", found.key.name, exc_info=True
            )
            return True
        return held is not None
