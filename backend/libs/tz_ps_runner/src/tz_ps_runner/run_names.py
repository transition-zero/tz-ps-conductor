from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from tz_ps_datawarehouse import NetworkNotFoundError, NetworkWarehouse, RunNameSpan
from tz_ps_datawarehouse.renames import build_rename_timeline, list_name_spans
from tz_ps_models import NetworkAlias, NetworkKey, NetworkRef, ProjectAlias, Run, StoredVersionInput


class RunNetworkNames:
    """Reads the aliases once, so a listing maps every run through one timeline."""

    def __init__(
        self,
        project_aliases: Sequence[ProjectAlias],
        network_aliases: Sequence[NetworkAlias],
        networks: NetworkWarehouse,
    ) -> None:
        self._project_aliases = project_aliases
        self._network_aliases = network_aliases
        self._networks = networks
        self._timeline = build_rename_timeline(project_aliases, network_aliases)
        self._spans: dict[NetworkKey, tuple[RunNameSpan, ...]] = {}

    def find_current_reference(self, run: Run) -> NetworkRef | None:
        """The run's network under the names it holds now, decided by the windows
        ``Runner.list_runs`` filters on, so a run reads under the name that lists it. A
        name that another network holds now answers as the run was submitted. None for a
        run of a handover, which names no stored network."""
        held = run.input
        if not isinstance(held, StoredVersionInput):
            return None
        reference = held.network
        key = NetworkKey(project=reference.project, name=reference.name)
        moved = self._timeline.find_current_key(key, as_of=run.created_at)
        if moved is None or not self._holds_the_run(moved, key, run.created_at):
            return reference
        return reference.model_copy(update={"project": moved.project, "name": moved.name})

    def _holds_the_run(self, moved: NetworkKey, key: NetworkKey, created_at: datetime) -> bool:
        return any(
            span.project == key.project
            and span.network == key.name
            and _is_within(span, created_at)
            for span in self._read_spans(moved)
        )

    def _read_spans(self, key: NetworkKey) -> tuple[RunNameSpan, ...]:
        if key not in self._spans:
            self._spans[key] = tuple(self._build_spans(key))
        return self._spans[key]

    def _build_spans(self, key: NetworkKey) -> list[RunNameSpan]:
        listed = list_name_spans(
            self._project_aliases, self._network_aliases, key.project, key.name
        )
        return build_spans_since_creation(listed, key, self._networks)


def build_spans_since_creation(
    spans: Sequence[RunNameSpan], key: NetworkKey, networks: NetworkWarehouse
) -> list[RunNameSpan]:
    """``list_name_spans`` reads a rename's target as free before the rename, so without
    this a run of a deleted network falls inside the span of the network that took its
    name. A network the warehouse no longer holds bounds nothing, so a run of a network
    renamed and then deleted still belongs to the last name that network held."""
    try:
        created_at = networks.get_record(key).created_at
    except NetworkNotFoundError:
        return list(spans)
    return build_spans_since_creation_date(spans, created_at)


def build_spans_since_creation_date(
    spans: Sequence[RunNameSpan], created_at: datetime
) -> list[RunNameSpan]:
    """A caller that already holds the network's creation date, such as a listing that
    reads a page of summaries, bounds the spans without a record read of its own."""
    return [
        span
        if span.created_from is not None and span.created_from >= created_at
        else span.model_copy(update={"created_from": created_at})
        for span in spans
    ]


def _is_within(span: RunNameSpan, at: datetime) -> bool:
    return (span.created_from is None or at >= span.created_from) and (
        span.created_before is None or at < span.created_before
    )
