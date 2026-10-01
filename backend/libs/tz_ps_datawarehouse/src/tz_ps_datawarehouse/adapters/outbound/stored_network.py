from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    SeriesIdentity,
    VersionInfo,
)
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._paths import (
    SERIES_DIRECTORY,
    MalformedSeriesNameError,
    build_series_directory,
    record_lock,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeriesError,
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
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import CorruptRecordError

SERIES_KEY = "series"
"""The record key naming the directory its partitions sit in."""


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

    def serialize(self, series_name: str) -> str:
        """The document as it is written, naming the directory that holds its
        partitions."""
        return json.dumps({**self.payload, SERIES_KEY: series_name}, indent=2) + "\n"


def build_split_record(
    document: dict[str, Any],
    created_at: datetime,
    max_inline_length: int | None = None,
    reader: SeriesReader | None = None,
    carried_from: StoredSeries | None = None,
    removed_series: frozenset[SeriesIdentity] = frozenset(),
) -> SplitRecord:
    """The same split a ``StoredNetwork`` dump makes, for a caller holding the document
    itself: the warehouse authors a run's version without ever building the model.

    ``carried_from`` is the parquet of the version ``document`` came from. A caller that
    holds a fresh ``NetworkModel`` dump passes none, because such a document holds every
    one of its numbers.
    """
    version_to_write = build_version_without_removed_series(
        build_version_with_incoming_series(
            build_version_to_write(document, max_inline_length), reader
        ),
        removed_series,
    )
    payload: dict[str, Any] = {
        "created_at": created_at.isoformat(),
        "network": version_to_write.document,
    }
    return SplitRecord(
        payload,
        version_to_write.rows,
        version_to_write.series_to_copy_from_update,
        SeriesToCopy.build_if_any(
            carried_from, version_to_write.series_to_copy_from_previous_version
        ),
    )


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
        except (
            json.JSONDecodeError,
            UnicodeDecodeError,
            KeyError,
            TypeError,
            MalformedTimestampError,
            MalformedSeriesNameError,
            IncompleteSeriesError,
            ValidationError,
        ) as unreadable:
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
            return parse_created_at(cls.payload_in(path)["created_at"])
        except (KeyError, TypeError, MalformedTimestampError) as unreadable:
            raise CorruptRecordError(path) from unreadable

    @classmethod
    def from_json(cls, raw: Any, record: Path, limits: DuckdbLimits) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError/IncompleteSeriesError/
        ValidationError when `raw` is not a record; the caller turns that into
        CorruptRecordError, which needs the path.

        The partitions are read only when the document says a long series left, so a
        record whose series are all inline opens no connection.
        """
        document = raw["network"]
        rows: Iterable[Row] = ()
        if holds_a_partition(document):
            name = str(raw.get(SERIES_KEY, SERIES_DIRECTORY))
            rows = StoredSeries(build_series_directory(record, name), limits).read()
        return StoredNetwork(
            created_at=parse_created_at(raw["created_at"]),
            network=NetworkModel.model_validate(build_restored_document(document, rows)),
        )


def parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as unreadable:
        raise MalformedTimestampError(raw) from unreadable


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""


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
    )
