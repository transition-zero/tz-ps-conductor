from __future__ import annotations

import hashlib
import logging
import unicodedata
from dataclasses import dataclass

from tz_ps_datawarehouse import RunStore
from tz_ps_datawarehouse.solved_network import (
    SolvedNetworkWriter,
    read_handover_metadata,
    write_handover_metadata_entry,
)
from tz_ps_models import (
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    NetworkKey,
    NetworkStatus,
    ObjectKey,
    RunInput,
    RunTarget,
    VersionId,
)
from tz_ps_models.run_result import RESULTS_RUN_ID
from tz_ps_models.values import MetadataValue
from tz_ps_ports import NetworkHandover, ObjectStore

from tz_ps_runner.errors import HandoverKeyReservedError, HandoverKeySharedError

logger = logging.getLogger(__name__)

HANDOVER_PREFIX = "handover"

MEASURES_PREFIX = "measures"
"""Apart from ``HANDOVER_PREFIX``, so the start-up sweep of jobs' handovers never takes a
version's measures handover, which belongs to no job."""

_SEPARATOR = "/"

_JOB_SEGMENT = 1

_TOPOLOGY = "topology.json"

_SERIES = "series.parquet"

_RUN_VALUES = "run_values.parquet"

_WORK_ID_LENGTH = 32


@dataclass(frozen=True)
class HandoverSpace:
    """One key prefix per job attempt, under the object store, and the writer that puts a
    solve into a run's target.

    Every key is derived from the job id and the attempt number and from nothing else.
    A uuid or a timestamp would make a replayed publish read an object the solve never
    wrote to, which is also why these are not temporary: they have to outlive the
    process that wrote them.
    """

    object_store: ObjectStore
    writer: SolvedNetworkWriter

    def build_input_handover(self, job_id: str, attempt: int) -> NetworkHandover:
        return self._build_handover_under(f"{_build_job_prefix(job_id)}/{attempt}/input")

    def build_output_handover(
        self, job_id: str, attempt: int, *, holds_labels: bool = False
    ) -> NetworkHandover:
        """``holds_labels`` is whether the network solved holds a dimension, which names
        the run values under ``HandoverKeys.run_values_by_label``."""
        return self._build_handover_with_run_values(
            f"{_build_job_prefix(job_id)}/{attempt}/output", holds_labels=holds_labels
        )

    def build_measures_handover(
        self, work_id: str, *, holds_labels: bool = False
    ) -> NetworkHandover:
        """Where a stored version is put to work out its measures. Derived from
        ``work_id`` alone, so a repeated attempt writes the same objects again.
        ``holds_labels`` is ``build_output_handover``'s."""
        return self._build_handover_with_run_values(
            f"{MEASURES_PREFIX}{_SEPARATOR}{work_id}", holds_labels=holds_labels
        )

    def build_handover_from_record(self, record: HandoverKeys) -> NetworkHandover:
        return NetworkHandover.build_from_record(record, self.object_store)

    def write_solved_network(
        self,
        input: HandoverKeys,
        solved: HandoverKeys,
        target: HandoverKeys,
        *,
        takes_changed_inputs: bool = False,
    ) -> None:
        self.writer.write_solved_network(
            self.build_handover_from_record(input),
            self.build_handover_from_record(solved),
            self.build_handover_from_record(target),
            takes_changed_inputs=takes_changed_inputs,
        )

    def write_changed_inputs(
        self, input: HandoverKeys, solved: HandoverKeys, target: HandoverKeys
    ) -> None:
        self.writer.write_changed_inputs(
            self.build_handover_from_record(input),
            self.build_handover_from_record(solved),
            self.build_handover_from_record(target),
        )

    def write_results_run_id(self, solved: HandoverKeys, run_id: str) -> None:
        write_handover_metadata_entry(
            self.build_handover_from_record(solved), RESULTS_RUN_ID, run_id
        )

    def write_network_without_results(
        self, input: HandoverKeys, target: HandoverKeys, status: NetworkStatus
    ) -> None:
        self.writer.write_network_without_results(
            self.build_handover_from_record(input), self.build_handover_from_record(target), status
        )

    def find_missing_key(self, keys: HandoverKeys) -> ObjectKey | None:
        return next((key for key in (keys.topology, keys.series) if not self._is_stored(key)), None)

    def _is_stored(self, key: ObjectKey) -> bool:
        return self.object_store.exists(key)

    def read_metadata(self, keys: HandoverKeys) -> dict[str, MetadataValue]:
        return read_handover_metadata(self.build_handover_from_record(keys))

    def discard_handovers(self, job_id: str) -> None:
        # Read the listing whole first: the loop deletes what the iterator walks.
        for key in list(self.object_store.iterate_keys_under(ObjectKey(_build_job_prefix(job_id)))):
            self.object_store.discard(key)

    def list_job_ids(self) -> list[str]:
        # iterate_keys_under answers a key at the prefix as well as under it, and an
        # object stored at "handover" itself names no job.
        keys = self.object_store.iterate_keys_under(ObjectKey(HANDOVER_PREFIX))
        segments = (key.split(_SEPARATOR) for key in keys)
        return sorted({held[_JOB_SEGMENT] for held in segments if len(held) > _JOB_SEGMENT})

    def _build_handover_under(self, prefix: str) -> NetworkHandover:
        return NetworkHandover(
            self.object_store,
            topology=ObjectKey(f"{prefix}{_SEPARATOR}{_TOPOLOGY}"),
            series=ObjectKey(f"{prefix}{_SEPARATOR}{_SERIES}"),
        )

    def _build_handover_with_run_values(
        self, prefix: str, *, holds_labels: bool
    ) -> NetworkHandover:
        run_values = ObjectKey(f"{prefix}{_SEPARATOR}{_RUN_VALUES}")
        return NetworkHandover(
            self.object_store,
            topology=ObjectKey(f"{prefix}{_SEPARATOR}{_TOPOLOGY}"),
            series=ObjectKey(f"{prefix}{_SEPARATOR}{_SERIES}"),
            run_values=None if holds_labels else run_values,
            run_values_by_label=run_values if holds_labels else None,
        )


def _build_job_prefix(job_id: str) -> str:
    return f"{HANDOVER_PREFIX}{_SEPARATOR}{job_id}"


def build_measures_work_id(key: NetworkKey, version: VersionId) -> str:
    """Names the work of filling one stored version's measures, as a run id names a solve.
    A digest, because a network name may hold the key separator and the work id also names
    a folder in the solve process."""
    encoded = "\0".join((key.project, key.name, version))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()[:_WORK_ID_LENGTH]


def validate_unreserved_keys(input: RunInput, target: RunTarget) -> None:
    for key in _list_object_keys(input, target):
        if _is_under_the_prefix(key):
            raise HandoverKeyReservedError(key, HANDOVER_PREFIX)


def validate_distinct_keys(input: RunInput, target: RunTarget) -> None:
    named: set[str] = set()
    for key in _list_object_keys(input, target):
        normalised = _normalise_key(key)
        if normalised in named:
            raise HandoverKeySharedError(key)
        named.add(normalised)


def _list_object_keys(input: RunInput, target: RunTarget) -> list[ObjectKey]:
    return [
        key
        for keys in _list_handover_keys(input, target)
        for key in (keys.topology, keys.series, keys.run_values, keys.run_values_by_label)
        if key is not None
    ]


def _list_handover_keys(input: RunInput, target: RunTarget) -> list[HandoverKeys]:
    held = [input.keys] if isinstance(input, HandoverInput) else []
    if isinstance(target, HandoverTarget):
        held.append(target.keys)
    return held


def _is_under_the_prefix(key: ObjectKey) -> bool:
    return _normalise_key(key).split(_SEPARATOR)[0] == HANDOVER_PREFIX


def _normalise_key(key: ObjectKey) -> str:
    # Unicode canonical caseless form, because a disk that ignores case or normalisation
    # keeps every such spelling in one file.
    return unicodedata.normalize("NFD", unicodedata.normalize("NFD", key).casefold())


def discard_orphan_handovers(space: HandoverSpace, store: RunStore) -> list[str]:
    """Do not add an age to this test: what survives a crash is a handover whose
    workflow is still to be recovered, and a timer would delete it out from under the
    replay."""
    orphans = [
        job_id
        for job_id in space.list_job_ids()
        if not store.has_job(job_id) or store.get_job(job_id).status.is_terminal
    ]
    for job_id in orphans:
        space.discard_handovers(job_id)
    if orphans:
        logger.info("deleted %d handover(s) whose job is gone or ended", len(orphans))
    return orphans
