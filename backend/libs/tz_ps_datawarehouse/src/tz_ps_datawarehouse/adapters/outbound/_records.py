"""The document a network is stored as on disk: the NetworkModel itself,
plus the moment the record was created. No version metadata is stored here
- that lives in git commit history for the git adapter, and is fixed/absent
for the JSON adapter, which keeps no version genealogy at all.

Shared by the JSON adapter, which reads and writes it, and the git
adapter's mirror, which only writes it - a mirror in any other shape would
strand the record if the warehouse were ever read back through the JSON
adapter.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from tz_ps_models import NetworkKey, NetworkModel

_NETWORK_KEY = "network"
_CREATED_KEY = "created_at"


class MalformedTimestampError(ValueError):
    """Its own type so a caller can catch a bad timestamp without also catching
    pydantic's ValidationError, which is a ValueError too."""


@dataclass(frozen=True)
class StoredNetwork:
    network: NetworkModel
    created_at: datetime


def dump_network_record(network: NetworkModel, created_at: datetime) -> str:
    payload = {
        _CREATED_KEY: created_at.isoformat(),
        _NETWORK_KEY: network.model_dump(mode="json"),
    }
    return json.dumps(payload, indent=2) + "\n"


def parse_network_record(raw: Any) -> StoredNetwork:
    """Raises KeyError/TypeError/MalformedTimestampError when `raw` is not a
    record; the caller turns that into CorruptRecordError, which needs the path."""
    return StoredNetwork(
        created_at=_parse_created_at(raw[_CREATED_KEY]),
        network=NetworkModel.model_validate(raw[_NETWORK_KEY]),
    )


def _parse_created_at(raw: Any) -> datetime:
    try:
        return datetime.fromisoformat(raw)
    except (TypeError, ValueError) as exc:
        raise MalformedTimestampError(raw) from exc


def parse_network_key(raw: Any) -> NetworkKey:
    """The name in the body is authoritative - the filename is a lossy slug."""
    network = raw[_NETWORK_KEY]
    return NetworkKey(project=network["project_name"], name=network["name"])
