from __future__ import annotations

import logging
from dataclasses import dataclass

from tz_ps_datawarehouse import RunStore
from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import NetworkHandover, ObjectStore

logger = logging.getLogger(__name__)

HANDOVER_PREFIX = "handover"

_SEPARATOR = "/"

_JOB_SEGMENT = 1

_TOPOLOGY = "topology.json"

_SERIES = "series.parquet"

_RUN_VALUES = "run_values.parquet"


@dataclass(frozen=True)
class HandoverSpace:
    """One key prefix per job attempt, under the object store.

    Every key is derived from the job id and the attempt number and from nothing else.
    A uuid or a timestamp would make a replayed publish read an object the solve never
    wrote to, which is also why these are not temporary: they have to outlive the
    process that wrote them.
    """

    object_store: ObjectStore

    def build_input_handover(self, job_id: str, attempt: int) -> NetworkHandover:
        return self._build_handover_under(f"{_build_job_prefix(job_id)}/{attempt}/input")

    def build_output_handover(self, job_id: str, attempt: int) -> NetworkHandover:
        prefix = f"{_build_job_prefix(job_id)}/{attempt}/output"
        return self._build_handover_under(
            prefix, run_values=ObjectKey(f"{prefix}{_SEPARATOR}{_RUN_VALUES}")
        )

    def build_handover_from_record(self, record: HandoverKeys) -> NetworkHandover:
        return NetworkHandover.build_from_record(record, self.object_store)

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

    def _build_handover_under(
        self, prefix: str, run_values: ObjectKey | None = None
    ) -> NetworkHandover:
        return NetworkHandover(
            self.object_store,
            topology=ObjectKey(f"{prefix}{_SEPARATOR}{_TOPOLOGY}"),
            series=ObjectKey(f"{prefix}{_SEPARATOR}{_SERIES}"),
            run_values=run_values,
        )


def _build_job_prefix(job_id: str) -> str:
    return f"{HANDOVER_PREFIX}{_SEPARATOR}{job_id}"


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
