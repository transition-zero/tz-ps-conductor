from __future__ import annotations

import threading
from collections.abc import Mapping
from concurrent.futures import Future
from typing import Any

from tz_ps_models import NetworkDocument, NetworkModel, parse_network_without_series

LARGEST_CACHED_NETWORK_COMPONENTS = 60_000
"""A network above this parses on every read. A PyPSA network of 43,788 components holds
about 110 MB once parsed, so this bounds the one entry at about 150 MB. A network whose
components each hold many values costs more for each component than that."""

VersionKey = tuple[str, str, str, str]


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

    Requests that read one version at once share one parse: the first parses, and the
    rest wait for its model or its error, whether or not the cache keeps that model.
    """

    def __init__(self, largest_components: int = LARGEST_CACHED_NETWORK_COMPONENTS) -> None:
        self._largest_components = largest_components
        self._held: tuple[VersionKey, NetworkModel] | None = None
        self._lock = threading.Lock()
        self._parses: dict[VersionKey, Future[NetworkModel]] = {}
        self._running_parses = 0

    def read_model(self, stored: NetworkDocument) -> NetworkModel:
        key = find_version_key(stored)
        if key is None:
            return self._parse_model(stored)
        found = self._find_model(key)
        if found is not None:
            return found
        parse, is_first = self._add_or_find_parse(key)
        if not is_first:
            return parse.result()
        return self._run_parse(stored, key, parse)

    def _add_or_find_parse(self, key: VersionKey) -> tuple[Future[NetworkModel], bool]:
        with self._lock:
            running = self._parses.get(key) or self._find_kept_parse(key)
            if running is not None:
                return running, False
            parse: Future[NetworkModel] = Future()
            self._parses[key] = parse
            return parse, True

    def _find_kept_parse(self, key: VersionKey) -> Future[NetworkModel] | None:
        # A parse that ended between the caller's cache read and the lock.
        found = self._find_model(key)
        if found is None:
            return None
        kept: Future[NetworkModel] = Future()
        kept.set_result(found)
        return kept

    def _run_parse(
        self, stored: NetworkDocument, key: VersionKey, parse: Future[NetworkModel]
    ) -> NetworkModel:
        # The outcome is set before the entry goes, so a read that arrives between the two
        # takes this parse's model rather than starting a parse of its own.
        try:
            model = self._parse_model(stored)
            self._set_held_model(stored, key, model)
        except BaseException as error:
            parse.set_exception(error)
            raise
        else:
            parse.set_result(model)
            return model
        finally:
            with self._lock:
                del self._parses[key]

    def _parse_model(self, stored: NetworkDocument) -> NetworkModel:
        # The cache keeps no model while any parse runs, so it never adds a model to the
        # ones those parses build.
        with self._lock:
            self._running_parses += 1
            self._held = None
        try:
            return parse_network_without_series(stored.document)
        finally:
            with self._lock:
                self._running_parses -= 1

    def _set_held_model(
        self, stored: NetworkDocument, key: VersionKey, model: NetworkModel
    ) -> None:
        if not self._holds_few_enough_components(stored.document):
            return
        with self._lock:
            if not self._running_parses:
                self._held = (key, model)

    def _find_model(self, key: VersionKey | None) -> NetworkModel | None:
        # Read once: a second read could answer what another request has since written.
        held = self._held
        if key is None or held is None or held[0] != key:
            return None
        return held[1]

    def _holds_few_enough_components(self, document: Mapping[str, Any]) -> bool:
        components = document.get("components")
        count = len(components) if isinstance(components, list) else 0
        return count <= self._largest_components


def find_version_key(stored: NetworkDocument) -> VersionKey | None:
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
