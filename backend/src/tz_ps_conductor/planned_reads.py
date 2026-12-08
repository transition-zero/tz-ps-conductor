from __future__ import annotations

from collections.abc import Callable
from typing import Generic, Protocol, TypeVar

from tz_ps_models import NetworkDocument, ValueQuery

from tz_ps_conductor.parsed_networks import VersionKey, build_version_key

LARGEST_KEPT_READS = 64
"""A page of charts asks about twenty formulas. A grouped plan holds one group code for each
component, so one entry over a network of 43,788 components holds about 1 MB."""

_PlanKey = tuple[VersionKey, str]


class KeptRead(Protocol):
    def can_be_kept(self) -> bool:
        """False where a later write can change what this plan reads under the same
        version id."""
        ...


_Read = TypeVar("_Read", bound=KeptRead)


class PlannedReads(Generic[_Read]):
    """The plans of one version's value queries, keyed by the query, so a page asked again
    parses and plans none of its formulas.

    The key is ``ParsedNetworks``' key and the version's status, because a plan reads
    whether the version is solved. One version is held at a time: a read of another version
    drops every plan of the one before. A document read with a component selection holds a
    part of its version, so no plan of it is kept.

    **A reader must not change the plan it gets back**, because the next request reads it.

    Two requests at once may each plan the same query, which wastes one plan, or keep a
    plan each, which drops one of the two.
    """

    def __init__(self, largest_count: int = LARGEST_KEPT_READS) -> None:
        self._largest_count = largest_count
        self._held: tuple[_PlanKey, dict[str, _Read]] | None = None

    def find_read(
        self, stored: NetworkDocument, query: ValueQuery, plan: Callable[[], _Read]
    ) -> _Read:
        version = _build_plan_key(stored)
        query_key = repr(query)
        found = self._find_kept(version, query_key)
        if found is not None:
            return found
        planned = plan()
        if version is not None and planned.can_be_kept():
            self._set_read(version, query_key, planned)
        return planned

    def _find_kept(self, version: _PlanKey | None, query_key: str) -> _Read | None:
        # Read once: a second read could answer what another request has since written.
        held = self._held
        if version is None or held is None or held[0] != version:
            return None
        return held[1].get(query_key)

    def _set_read(self, version: _PlanKey, query_key: str, planned: _Read) -> None:
        # A new dict on each write, because another thread may be reading the one held.
        held = self._held
        reads = {} if held is None or held[0] != version else dict(held[1])
        reads.pop(query_key, None)
        if len(reads) >= self._largest_count:
            reads.pop(next(iter(reads)))
        reads[query_key] = planned
        self._held = (version, reads)


def _build_plan_key(stored: NetworkDocument) -> _PlanKey | None:
    version = build_version_key(stored)
    if version is None:
        return None
    return version, stored.record.version.status.value
