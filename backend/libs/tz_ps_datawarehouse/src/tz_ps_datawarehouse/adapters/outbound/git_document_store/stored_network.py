from __future__ import annotations

import json
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    SeriesIdentity,
    VersionInfo,
)
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._attachments import read_attachment_files
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    Row,
    SeriesReader,
    SeriesToCopy,
    StoredSeries,
    build_restored_document,
    build_version_to_write,
    build_version_with_incoming_series,
    build_version_without_removed_series,
    holds_a_partition,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    SERIES_DIRECTORY,
    build_series_directory,
    record_lock,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import CorruptRecordError

SERIES_KEY = "series"
"""The record key naming the directory its partitions sit in."""

VERSION_KEY = "version_id"
"""The record key holding the token each write mints. A record written before it
existed has none."""

AUTHORING_IMPORT_KEY = "authoring_import_id"

ATTACHMENTS_KEY = "attachments"
"""The record key naming the directory its attachments sit in. A record with no
attachments has none."""


@dataclass(frozen=True)
class SplitRecord:
    """A record as it is stored: the document, and the rows its long series left for.
    An adapter persists the two however it can, as files or as blobs in a commit."""

    payload: dict[str, Any]
    rows: list[Row]

    series_to_copy_from_update: SeriesToCopy[StoredObject] | None = None

    series_to_copy_from_previous_version: SeriesToCopy[StoredSeries] | None = None
    """Without it a version built on a stored document names numbers that nothing
    holds."""

    def serialize(
        self, series_name: str, version_id: str, attachments_name: str | None = None
    ) -> str:
        """The document as it is written, naming the directories that hold its
        partitions and its attachments, and the version it is."""
        record = {**self.payload, SERIES_KEY: series_name, VERSION_KEY: version_id}
        if attachments_name is not None:
            record[ATTACHMENTS_KEY] = attachments_name
        return json.dumps(record, indent=2) + "\n"


def build_split_record(
    document: dict[str, Any],
    created_at: datetime,
    max_inline_length: int | None = None,
    reader: SeriesReader | None = None,
    carried_from: StoredSeries | None = None,
    removed_series: frozenset[SeriesIdentity] = frozenset(),
    kept_timesteps: tuple[int, ...] | None = None,
) -> SplitRecord:
    """The same split a ``StoredNetwork`` dump makes, for a caller holding the document
    itself: the warehouse authors a run's version without ever building the model.

    ``carried_from`` is the parquet of the version ``document`` came from. A caller that
    holds a fresh ``NetworkModel`` dump passes none, because such a document holds every
    one of its numbers. ``kept_timesteps`` cuts what is copied from ``carried_from`` to
    a sliced axis, which ``document`` already holds.
    """
    version_to_write = build_version_without_removed_series(
        build_version_with_incoming_series(
            build_version_to_write(document, max_inline_length), reader
        ),
        removed_series,
    )
    return SplitRecord(
        _build_payload(version_to_write.document, created_at),
        version_to_write.rows,
        version_to_write.series_to_copy_from_update,
        SeriesToCopy.build_if_any(
            carried_from, version_to_write.series_to_copy_from_previous_version, kept_timesteps
        ),
    )


def build_unsplit_record(document: dict[str, Any], created_at: datetime) -> SplitRecord:
    """A record holding ``document`` as it stands, for a version that keeps the partitions
    its parent wrote: ``document`` is already split, and names them."""
    return SplitRecord(_build_payload(document, created_at), [])


def _build_payload(document: dict[str, Any], created_at: datetime) -> dict[str, Any]:
    return {"created_at": created_at.isoformat(), "network": document}


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def serialize(
        self,
        max_inline_length: int | None = None,
        reader: SeriesReader | None = None,
    ) -> SplitRecord:
        return build_split_record(
            self.network.model_dump(mode="json"), self.created_at, max_inline_length, reader
        )

    @classmethod
    def load(cls, path: Path, limits: DuckdbLimits) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw, path, limits)
        except (KeyError, TypeError, ValueError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def payload_in(cls, path: Path) -> dict[str, Any]:
        """The stored record as written, with no series put back and no model built."""
        try:
            with record_lock(path):
                raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
            return raw
        except (json.JSONDecodeError, UnicodeDecodeError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def created_at_in(cls, path: Path) -> datetime:
        try:
            return datetime.fromisoformat(cls.payload_in(path)["created_at"])
        except (KeyError, TypeError, ValueError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def from_json(cls, raw: Any, record: Path, limits: DuckdbLimits) -> StoredNetwork:
        """Raises KeyError/TypeError/ValueError when `raw` is not a record; the caller
        turns that into CorruptRecordError, which needs the path.

        The partitions are read only when the document says a long series left, so a
        record whose series are all inline opens no connection.
        """
        document = raw["network"]
        rows: Iterable[Row] = ()
        if holds_a_partition(document):
            name = str(raw.get(SERIES_KEY, SERIES_DIRECTORY))
            rows = StoredSeries(build_series_directory(record, name), limits).read()
        network = NetworkModel.model_validate(build_restored_document(document, rows))
        network.attachments = read_attachment_files(record, raw.get(ATTACHMENTS_KEY))
        return StoredNetwork(created_at=datetime.fromisoformat(raw["created_at"]), network=network)


def build_record(
    document: Mapping[str, Any], *, created_at: datetime, version: VersionInfo
) -> NetworkRecord:
    """What a stored network document says about itself.

    Raises KeyError/TypeError/ValueError when ``document`` is not a stored network; the
    caller turns that into CorruptRecordError, which needs the path.
    """
    return NetworkRecord(
        key=NetworkKey(project=document["project_name"], name=document["name"]),
        framework_name=document["framework_name"],
        created_at=created_at,
        metadata=dict(document.get("metadata") or {}),
        version=version,
        timesteps=tuple(str(label) for label in document.get("timesteps") or ()),
        resolution=document.get("resolution"),
        description=str(document.get("description") or ""),
        constraints=tuple(document.get("constraints") or ()),
        component_counts=_count_components_by_type(document),
    )


def _count_components_by_type(document: Mapping[str, Any]) -> dict[str, int]:
    return dict(
        Counter(
            str(component["component_type"])
            for component in document.get("components") or ()
            if component.get("component_type")
        )
    )
