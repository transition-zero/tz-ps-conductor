"""The parsed form of the version that a read of a version's values last asked for."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import NetworkDocument, NetworkModel, parse_network_without_series

LARGEST_CACHED_NETWORK_COMPONENTS = 60_000
"""A network above this parses on every read. A PyPSA network of 43,788 components holds
about 110 MB once parsed, so this bounds the one entry at about 150 MB. A network whose
components each hold many values costs more for each component than that."""

_VersionKey = tuple[str, str, str, str]


class ParsedNetworks:
    """One version's parsed model, keyed by the version that holds it.

    **A reader must not change the model it gets back.** Three paths read it: a value
    query, a derived value's results and a reference preview. A change by any of them
    would reach the next request.

    The key carries the network's creation time, because a version id does not name one
    network on its own. A PostgreSQL version id is the version's own number, which starts
    again at 1 for each new network, and a delete frees the name for a new network. The
    creation time never moves, so two networks of one name hold two different keys.

    Only the whole network is kept: a document read with a component selection holds a
    part of that version, under the same id.

    Two requests at once may each parse the same version, which wastes one parse. Neither
    can read the other's model: the key and the model are one value, written at once.
    """

    def __init__(self, largest_components: int = LARGEST_CACHED_NETWORK_COMPONENTS) -> None:
        self._largest_components = largest_components
        self._held: tuple[_VersionKey, NetworkModel] | None = None

    def read_model(self, stored: NetworkDocument) -> NetworkModel:
        key = _build_key(stored)
        found = self._find_model(key)
        if found is not None:
            return found
        # Dropped before the parse, and held in no local, so one network's two models
        # never live at once.
        self._held = None
        model = parse_network_without_series(stored.document)
        if key is not None and self._holds_few_enough_components(stored.document):
            self._held = (key, model)
        return model

    def _find_model(self, key: _VersionKey | None) -> NetworkModel | None:
        # Read once: a second read could answer what another request has since written.
        held = self._held
        if key is None or held is None or held[0] != key:
            return None
        return held[1]

    def _holds_few_enough_components(self, document: Mapping[str, Any]) -> bool:
        components = document.get("components")
        count = len(components) if isinstance(components, list) else 0
        return count <= self._largest_components


def _build_key(stored: NetworkDocument) -> _VersionKey | None:
    """None for a document that holds a part of its version, which no key separates from
    the whole of it."""
    if stored.component_total is not None:
        return None
    record = stored.record
    return (
        record.key.project,
        record.key.name,
        record.created_at.isoformat(),
        str(record.version.version_id),
    )
