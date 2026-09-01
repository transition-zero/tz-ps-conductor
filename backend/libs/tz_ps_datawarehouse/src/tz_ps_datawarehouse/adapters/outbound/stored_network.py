from __future__ import annotations

import json
from collections.abc import Callable, Iterable, Mapping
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
    HandoverSelection,
    IncompleteSeriesError,
    Row,
    SeriesDataset,
    SolvedHandover,
    add_solved_series,
    holds_a_partition,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import CorruptRecordError

SERIES_KEY = "series"
"""The record key naming the directory its partitions sit in."""

SeriesIn = Callable[[str], SeriesDataset]
"""Turns the directory name a record document carries into the dataset holding it."""


def series_in(record: Path, limits: DuckdbLimits) -> SeriesIn:
    """A record's partitions, wherever its own document says they sit."""

    def dataset_named(name: str) -> SeriesDataset:
        return SeriesDataset(series_directory(record, name), limits)

    return dataset_named


@dataclass(frozen=True)
class SplitRecord:
    """A record as it is stored: the document, and the rows its long series left for.
    An adapter persists the two however it can, as files or as blobs in a commit."""

    payload: dict[str, Any]
    rows: list[Row]

    handover: HandoverSelection | None = None
    """What a solve wrote, which this version copies from parquet to parquet."""

    def text(self, series_name: str) -> str:
        """The document as it is written, naming the directory that holds its
        partitions."""
        return json.dumps({**self.payload, SERIES_KEY: series_name}, indent=2) + "\n"


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def dump(
        self,
        max_inline_length: int | None = None,
        handover: SolvedHandover | None = None,
    ) -> SplitRecord:
        split = add_solved_series(
            split_long_series(self.network.model_dump(mode="json"), max_inline_length), handover
        )
        payload: dict[str, Any] = {
            "created_at": self.created_at.isoformat(),
            "network": split.document,
        }
        return SplitRecord(payload, split.rows, split.handover)

    @classmethod
    def load(cls, path: Path, series_in: SeriesIn) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw, series_in)
        except (
            json.JSONDecodeError,
            KeyError,
            TypeError,
            MalformedTimestampError,
            MalformedSeriesNameError,
            IncompleteSeriesError,
        ) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def payload_in(cls, path: Path) -> dict[str, Any]:
        """The stored record as written, with no series put back and no model built.

        For a caller that wants a fact the document already holds: ``load`` opens
        DuckDB and decodes every partition to reach one.
        """
        try:
            with record_lock(path):
                raw: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
            return raw
        except json.JSONDecodeError as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def created_at_in(cls, path: Path) -> datetime:
        """The record's creation time alone, which a save carries forward rather than
        restamping."""
        try:
            return parse_created_at(cls.payload_in(path)["created_at"])
        except (KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def from_json(cls, raw: Any, series_in: SeriesIn) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError/IncompleteSeriesError when
        `raw` is not a record; the caller turns that into CorruptRecordError, which
        needs the path.

        ``series_in`` is required rather than optional: without it a document naming
        partitions would read back as a network missing those numbers, with no error.
        It is called only when the document says a long series left, so a record whose
        series are all inline opens no connection.
        """
        document = raw["network"]
        rows: Iterable[Row] = ()
        if holds_a_partition(document):
            rows = series_in(str(raw.get(SERIES_KEY, SERIES_DIRECTORY))).read()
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

    None of these facts is in a series, so an adapter answers this without extracting
    or decoding one partition.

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
