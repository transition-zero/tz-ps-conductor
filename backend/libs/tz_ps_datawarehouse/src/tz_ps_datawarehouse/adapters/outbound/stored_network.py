from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkModel

from tz_ps_datawarehouse.adapters.outbound._paths import record_lock
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    HandoverSelection,
    Row,
    SeriesDataset,
    SolvedHandover,
    add_solved_series,
    holds_a_partition,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.errors import CorruptRecordError
from tz_ps_datawarehouse.series_placement import SeriesPlacement


@dataclass(frozen=True)
class SplitRecord:
    """A record as it is stored: the document, and the rows its long series left for.
    An adapter persists the two however it can, as files or as blobs in a commit."""

    text: str
    rows: list[Row]

    handover: HandoverSelection | None = None
    """What a solve wrote, which this version copies from parquet to parquet."""


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def dump(
        self,
        placement: SeriesPlacement | None = None,
        handover: SolvedHandover | None = None,
    ) -> SplitRecord:
        split = add_solved_series(
            split_long_series(self.network.model_dump(mode="json"), placement), handover
        )
        payload = {
            "created_at": self.created_at.isoformat(),
            "network": split.document,
        }
        return SplitRecord(json.dumps(payload, indent=2) + "\n", split.rows, split.handover)

    @classmethod
    def load(cls, path: Path, series: SeriesDataset | None = None) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw, series)
        except (json.JSONDecodeError, KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def from_json(cls, raw: Any, series: SeriesDataset | None = None) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError when `raw` is not a
        record; the caller turns that into CorruptRecordError, which needs the path.

        ``series`` is read only when the document says a long series left it, so a
        record whose series are all inline opens no connection.
        """
        document = raw["network"]
        rows = series.read() if series is not None and holds_a_partition(document) else ()
        return StoredNetwork(
            created_at=_parse_created_at(raw["created_at"]),
            network=NetworkModel.model_validate(restore_long_series(document, rows)),
        )


def _parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise MalformedTimestampError(raw) from exc


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""
