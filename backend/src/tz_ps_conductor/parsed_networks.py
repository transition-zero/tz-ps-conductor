"""The parsed form of the version a value query last read, kept between requests."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_models import NetworkDocument, NetworkModel, parse_network_without_series

LARGEST_CACHED_NETWORK_COMPONENTS = 60_000
"""A network above this parses on every read. A PyPSA network of 43,788 components holds
about 110 MB once parsed, so this bounds the one entry at about 150 MB."""

_VersionKey = tuple[str, str, str]


class ParsedNetworks:
    """One version's parsed model, keyed by the version that holds it.

    **A reader must not change the model it gets back.** Every caller of a value query
    reads it, and a change would reach the next request through this cache.

    A version id names one set of components that no write can change, so an entry cannot
    go stale. Only the whole network is kept: a document read with a component selection
    holds a part of that version, under the same id.

    Two requests at once may each parse the same version, which wastes one parse. Neither
    can read the other's model: the key and the model are one value, written at once.
    """

    def __init__(self, largest_components: int = LARGEST_CACHED_NETWORK_COMPONENTS) -> None:
        self._largest_components = largest_components
        self._held: tuple[_VersionKey, NetworkModel] | None = None

    def read_model(self, stored: NetworkDocument) -> NetworkModel:
        key = _build_key(stored)
        # Read once: a second read could answer what another request has since written.
        held = self._held
        if key is not None and held is not None and held[0] == key:
            return held[1]
        # Dropped before the parse, so two models of one network never live at once.
        self._held = None
        model = parse_network_without_series(stored.document)
        if key is not None and self._holds_few_enough_components(stored.document):
            self._held = (key, model)
        return model

    def _holds_few_enough_components(self, document: Mapping[str, Any]) -> bool:
        held = document.get("components")
        count = len(held) if isinstance(held, list) else 0
        return count <= self._largest_components


def _build_key(stored: NetworkDocument) -> _VersionKey | None:
    """None for a document that holds a part of its version, which no key separates from
    the whole of it."""
    if stored.component_total is not None:
        return None
    record = stored.record
    return (record.key.project, record.key.name, str(record.version.version_id))
