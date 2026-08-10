"""The document a network is stored as on disk: its current VersionInfo
alongside the NetworkModel itself.

Shared by the JSON adapter, which reads and writes it, and the git
adapter's mirror, which only writes it - a mirror in any other shape would
strand the record if the warehouse were ever read back through the JSON
adapter.
"""

from __future__ import annotations

import json
from typing import Any

from tz_ps_models import NetworkKey, NetworkModel, VersionInfo

_VERSION_KEY = "version"
_NETWORK_KEY = "network"


def dump_network_record(info: VersionInfo, network: NetworkModel) -> str:
    payload = {
        _VERSION_KEY: info.model_dump(mode="json"),
        _NETWORK_KEY: network.model_dump(mode="json"),
    }
    return json.dumps(payload, indent=2) + "\n"


def parse_network_record(raw: Any) -> tuple[VersionInfo, NetworkModel]:
    """Raises KeyError/TypeError when `raw` is not a record; the caller
    turns that into CorruptRecordError, which needs the path."""
    return (
        VersionInfo.model_validate(raw[_VERSION_KEY]),
        NetworkModel.model_validate(raw[_NETWORK_KEY]),
    )


def parse_network_key(raw: Any) -> NetworkKey:
    """The name in the body is authoritative - the filename is a lossy slug."""
    network = raw[_NETWORK_KEY]
    return NetworkKey(project=network["project_name"], name=network["name"])
