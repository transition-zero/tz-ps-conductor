"""The document a network is stored as on disk: its current VersionInfo
alongside the NetworkModel itself, plus the moment the record was created.

Shared by the JSON adapter, which reads and writes it, and the git
adapter's mirror, which only writes it - a mirror in any other shape would
strand the record if the warehouse were ever read back through the JSON
adapter.
"""

from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from tz_ps_models import NetworkKey, NetworkModel, NetworkVersion, VersionInfo

_VERSION_KEY = "version"
_NETWORK_KEY = "network"
_CREATED_KEY = "created_at"


class MalformedTimestampError(ValueError):
    """A stored creation time that is not a timestamp.

    Named so a caller can catch it without also catching pydantic's
    ValidationError, which is a ValueError too.
    """


class StoredNetwork(NetworkVersion):
    """What a record document holds: a NetworkVersion plus when the record was
    created, which no version carries."""

    created_at: datetime


def dump_network_record(info: VersionInfo, network: NetworkModel, created_at: datetime) -> str:
    payload = {
        _VERSION_KEY: info.model_dump(mode="json"),
        _CREATED_KEY: created_at.isoformat(),
        _NETWORK_KEY: network.model_dump(mode="json"),
    }
    return json.dumps(payload, indent=2) + "\n"


def parse_network_record(raw: Any) -> StoredNetwork:
    """Raises KeyError/TypeError/MalformedTimestampError when `raw` is not a
    record; the caller turns that into CorruptRecordError, which needs the path."""
    info = VersionInfo.model_validate(raw[_VERSION_KEY])
    return StoredNetwork(
        version=info,
        created_at=_created_at_in(raw, info),
        network=NetworkModel.model_validate(raw[_NETWORK_KEY]),
    )


def _created_at_in(raw: Any, info: VersionInfo) -> datetime:
    """A record written before creation time was stored has only its version's
    timestamp to offer, which is the right answer for one never updated."""
    stored = raw.get(_CREATED_KEY)
    if stored is None:
        return info.created_at
    try:
        return datetime.fromisoformat(stored)
    except ValueError as exc:
        raise MalformedTimestampError(stored) from exc


def parse_network_key(raw: Any) -> NetworkKey:
    """The name in the body is authoritative - the filename is a lossy slug."""
    network = raw[_NETWORK_KEY]
    return NetworkKey(project=network["project_name"], name=network["name"])
