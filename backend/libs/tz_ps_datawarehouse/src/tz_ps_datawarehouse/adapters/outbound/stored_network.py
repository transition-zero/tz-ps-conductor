from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tz_ps_models import NetworkModel

from tz_ps_datawarehouse.adapters.outbound._paths import record_lock
from tz_ps_datawarehouse.errors import CorruptRecordError


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime

    def dump(self) -> str:
        payload = {
            "created_at": self.created_at.isoformat(),
            "network": self.network.model_dump(mode="json"),
        }
        return json.dumps(payload, indent=2) + "\n"

    @classmethod
    def load(cls, path: Path) -> StoredNetwork:
        try:
            raw = None
            with record_lock(path):
                raw = json.loads(path.read_text(encoding="utf-8"))
            return StoredNetwork.from_json(raw)
        except (json.JSONDecodeError, KeyError, TypeError, MalformedTimestampError) as exc:
            raise CorruptRecordError(path) from exc

    @classmethod
    def from_json(cls, raw: Any) -> StoredNetwork:
        """Raises KeyError/TypeError/MalformedTimestampError when `raw` is not a
        record; the caller turns that into CorruptRecordError, which needs the path."""
        return StoredNetwork(
            created_at=_parse_created_at(raw["created_at"]),
            network=NetworkModel.model_validate(raw["network"]),
        )


def _parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise MalformedTimestampError(raw) from exc


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""
