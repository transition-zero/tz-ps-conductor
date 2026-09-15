from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    NetworkSummary,
    VersionInfo,
)

from tz_ps_datawarehouse.adapters.outbound._paths import (
    SERIES_DIRECTORY,
    MalformedSeriesNameError,
    record_lock,
    series_directory,
)
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    CarriedSelection,
    HandoverReader,
    HandoverSelection,
    IncompleteSeriesError,
    Row,
    SeriesDataset,
    SplitDocument,
    add_handover_series,
    holds_a_partition,
    restore_long_series,
    split_long_series,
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

    handover: HandoverSelection | None = None

    carried: CarriedSelection | None = None
    """The parent version's parquet, and which of its series this version keeps. Without
    it a version authored from a stored document names numbers that nothing holds."""

    def text(self, series_name: str) -> str:
        """The document as it is written, naming the directory that holds its
        partitions."""
        return json.dumps({**self.payload, SERIES_KEY: series_name}, indent=2) + "\n"


def dump_document(
    document: dict[str, Any],
    created_at: datetime,
    max_inline_length: int | None = None,
    handover: HandoverReader | None = None,
    carried_from: SeriesDataset | None = None,
) -> SplitRecord:
    """The same split a ``StoredNetwork`` dump makes, for a caller holding the document
    itself: the warehouse authors a run's version without ever building the model.

    ``carried_from`` is the parquet of the version ``document`` came from. A caller that
    holds a fresh ``NetworkModel`` dump passes none, because such a document holds every
    one of its numbers.
    """
    split = add_handover_series(split_long_series(document, max_inline_length), handover)
    payload: dict[str, Any] = {
        "created_at": created_at.isoformat(),
        "network": split.document,
    }
    return SplitRecord(payload, split.rows, split.handover, _carried(split, carried_from))


def _carried(split: SplitDocument, dataset: SeriesDataset | None) -> CarriedSelection | None:
    if dataset is None or not split.carried:
        return None
    return CarriedSelection(dataset, split.carried)


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def dump(
        self,
        max_inline_length: int | None = None,
        handover: HandoverReader | None = None,
    ) -> SplitRecord:
        return dump_document(
            self.network.model_dump(mode="json"), self.created_at, max_inline_length, handover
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
        ) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def payload_in(cls, path: Path) -> dict[str, Any]:
        """The stored record as written, with no series put back and no model built."""
        try:
            with record_lock(path):
                raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
            return raw
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def created_at_in(cls, path: Path) -> datetime:
        try:
            return parse_created_at(cls.payload_in(path)["created_at"])
        except (KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def from_json(cls, raw: Any, record: Path, limits: DuckdbLimits) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError/IncompleteSeriesError when
        `raw` is not a record; the caller turns that into CorruptRecordError, which
        needs the path.

        The partitions are read only when the document says a long series left, so a
        record whose series are all inline opens no connection.
        """
        document = raw["network"]
        rows: Iterable[Row] = ()
        if holds_a_partition(document):
            name = str(raw.get(SERIES_KEY, SERIES_DIRECTORY))
            rows = SeriesDataset(series_directory(record, name), limits).read()
        return StoredNetwork(
            created_at=parse_created_at(raw["created_at"]),
            network=NetworkModel.model_validate(restore_long_series(document, rows)),
        )


def parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise MalformedTimestampError(raw) from exc


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""


def summary_of(document: Mapping[str, Any], version: VersionInfo) -> NetworkSummary:
    """What a stored network document says about itself.

    Raises KeyError/TypeError/ValueError when ``document`` is not a stored network; the
    caller turns that into CorruptRecordError, which needs the path.
    """
    return NetworkSummary(
        key=NetworkKey(project=document["project_name"], name=document["name"]),
        framework_name=str(document["framework_name"]),
        version=version,
        status=NetworkStatus(document.get("status", NetworkStatus.NOT_RUN)),
        metadata=dict(document.get("metadata") or {}),
    )
