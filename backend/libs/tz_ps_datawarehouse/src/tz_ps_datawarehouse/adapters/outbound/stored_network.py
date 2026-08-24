from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkModel

from tz_ps_datawarehouse.adapters.outbound._paths import record_lock
from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    decode_partitions,
    encode_partitions,
    restore_long_series,
    split_long_series,
)
from tz_ps_datawarehouse.errors import CorruptRecordError
from tz_ps_datawarehouse.series_placement import SeriesPlacement


@dataclass(frozen=True)
class SplitRecord:
    """A record as it is stored: the document, and the partitions its long series left
    for. An adapter persists the two however it can, as files or as blobs in a commit."""

    text: str
    partitions: dict[str, bytes]


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def dump(self, placement: SeriesPlacement | None = None) -> SplitRecord:
        split = split_long_series(self.network.model_dump(mode="json"), placement)
        payload = {
            "created_at": self.created_at.isoformat(),
            "network": split.document,
        }
        return SplitRecord(json.dumps(payload, indent=2) + "\n", encode_partitions(split.rows))

    @classmethod
    def load(cls, path: Path, partitions: dict[str, bytes] | None = None) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw, partitions)
        except (json.JSONDecodeError, KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def from_json(cls, raw: Any, partitions: dict[str, bytes] | None = None) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError when `raw` is not a
        record; the caller turns that into CorruptRecordError, which needs the path.

        ``partitions`` holds whatever the long series were written to. A record whose
        series are all inline needs none, which is every record stored before they
        existed.
        """
        document = restore_long_series(raw["network"], decode_partitions(partitions or {}))
        return StoredNetwork(
            created_at=_parse_created_at(raw["created_at"]),
            network=NetworkModel.model_validate(document),
        )


def _parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise MalformedTimestampError(raw) from exc


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""
