"""Where an export's input and file sit in the object store."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from tz_ps_datawarehouse import ExportStore
from tz_ps_models import ExportStatus, NetworkExport, ObjectKey
from tz_ps_ports import NetworkHandover, ObjectStore, SeekableBinaryStream

logger = logging.getLogger(__name__)

EXPORT_PREFIX = "exports"
"""Apart from the runner's ``handover`` prefix, so its sweep never takes an export's input."""

_SEPARATOR = "/"
_EXPORT_SEGMENT = 1


@dataclass(frozen=True)
class ExportSpace:
    """Every key is derived from the export id alone, so a replayed write writes the same
    objects again."""

    object_store: ObjectStore

    def build_input_handover(self, export_id: str) -> NetworkHandover:
        prefix = f"{_build_export_prefix(export_id)}{_SEPARATOR}input"
        return NetworkHandover(
            self.object_store,
            topology=ObjectKey(f"{prefix}{_SEPARATOR}topology.json"),
            series=ObjectKey(f"{prefix}{_SEPARATOR}series.parquet"),
        )

    def build_file_key(self, export_id: str) -> ObjectKey:
        return ObjectKey(f"{_build_export_prefix(export_id)}{_SEPARATOR}file")

    def open_file(self, key: ObjectKey) -> SeekableBinaryStream:
        return self.object_store.open_for_read_seekable(key)

    def has_file(self, export_id: str) -> bool:
        return self.object_store.exists(self.build_file_key(export_id))

    def discard_file(self, export_id: str) -> None:
        self.object_store.discard(self.build_file_key(export_id))

    def discard_input(self, export_id: str) -> None:
        self.build_input_handover(export_id).discard()

    def discard_objects(self, export_id: str) -> None:
        # A write a kill left unfinished is listed nowhere, so each key goes by name too.
        self.discard_file(export_id)
        self.discard_input(export_id)
        # Read the listing whole first: the loop deletes what the iterator walks.
        prefix = ObjectKey(_build_export_prefix(export_id))
        for key in list(self.object_store.iterate_keys_under(prefix)):
            self.object_store.discard(key)

    def list_export_ids(self) -> list[str]:
        keys = self.object_store.iterate_keys_under(ObjectKey(EXPORT_PREFIX))
        segments = (key.split(_SEPARATOR) for key in keys)
        return sorted({held[_EXPORT_SEGMENT] for held in segments if len(held) > _EXPORT_SEGMENT})


def _build_export_prefix(export_id: str) -> str:
    return f"{EXPORT_PREFIX}{_SEPARATOR}{export_id}"


def _has_ended(exported: NetworkExport) -> bool:
    return exported.outcome is not None or exported.status is ExportStatus.CANCELLED


def discard_ended_export_objects(space: ExportSpace, store: ExportStore) -> list[str]:
    """Call it before the durable runtime starts, so no export of this process can end
    while it runs. Do not add an age to this test: an export with no outcome keeps its
    input for the replay, and an ended one keeps nothing past a restart. A cancelled
    export has ended with no outcome, and this is what finishes a cancel whose own
    clean-up never ran."""
    ended = [
        export_id
        for export_id in space.list_export_ids()
        if not store.has_export(export_id) or _has_ended(store.get(export_id))
    ]
    for export_id in ended:
        space.discard_objects(export_id)
    if ended:
        logger.info("deleted the objects of %d export(s) that are gone or ended", len(ended))
    return ended
