"""Which reads answer the version's model already parsed, and which parse it again.

A read that answers the same object parsed nothing, and a read that answers another object
parsed that network again."""

from __future__ import annotations

import gc
import threading
import weakref
from collections.abc import Iterator, Mapping
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    NetworkDocument,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    VersionId,
    VersionInfo,
    parse_network_without_series,
)

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import parsed_networks
from tz_ps_conductor.parsed_networks import ParsedNetworks

_WHEN = datetime(2026, 12, 3, tzinfo=UTC)


def _build_document(
    *names: str,
    version: str = "1",
    network: str = "baseline",
    created_at: datetime = _WHEN,
    component_total: int | None = None,
) -> NetworkDocument:
    record = NetworkRecord(
        key=NetworkKey(project="acme", name=network),
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        created_at=created_at,
        metadata={},
        version=VersionInfo(
            version_id=VersionId(version), version_number=1, title="v1", created_at=_WHEN
        ),
    )
    document: dict[str, Any] = {
        "name": network,
        "project_name": "acme",
        "framework_name": tz_ps_pypsa.FRAMEWORK_NAME,
        "timesteps": [],
        "components": [{"component_type": "Bus", "name": name} for name in names],
        "parameters": [],
    }
    return NetworkDocument(record, document, (), component_total=component_total)


def test_a_second_read_of_one_version_answers_the_model_it_parsed() -> None:
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north"))
    second = held.read_model(_build_document("north"))

    # Assert
    assert first is second


def test_a_read_of_another_version_parses_again() -> None:
    """A version id names one set of components, so a new id is a new network to read."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north", version="1"))
    second = held.read_model(_build_document("north", "south", version="2"))

    # Assert
    assert first is not second
    assert [component.name for component in second.list_components("Bus")] == ["north", "south"]


def test_a_read_of_another_network_under_one_version_id_parses_again() -> None:
    """Each network numbers its own versions, so two networks both hold a version 1."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north"))
    second = held.read_model(_build_document("north", network="elsewhere"))

    # Assert
    assert first is not second


def test_the_first_version_is_parsed_again_once_another_is_read() -> None:
    """One version is kept, so reading a second drops the first rather than holding both."""
    # Arrange
    held = ParsedNetworks()
    first = held.read_model(_build_document("north", version="1"))

    # Act
    held.read_model(_build_document("north", version="2"))
    again = held.read_model(_build_document("north", version="1"))

    # Assert
    assert again is not first


def test_a_document_holding_part_of_its_version_is_parsed_again() -> None:
    """A read with a component selection answers some of the version's components under the
    version's own id, so nothing tells it apart from the whole of it."""
    # Arrange
    held = ParsedNetworks()

    # Act
    first = held.read_model(_build_document("north", component_total=2))
    second = held.read_model(_build_document("north", component_total=2))

    # Assert
    assert first is not second


def test_a_network_of_more_components_than_the_cap_is_parsed_again() -> None:
    # Arrange
    held = ParsedNetworks(largest_components=1)

    # Act
    first = held.read_model(_build_document("north", "south"))
    second = held.read_model(_build_document("north", "south"))

    # Assert
    assert first is not second


def test_a_network_of_the_cap_exactly_answers_the_model_it_parsed() -> None:
    # Arrange
    held = ParsedNetworks(largest_components=2)

    # Act
    first = held.read_model(_build_document("north", "south"))
    second = held.read_model(_build_document("north", "south"))

    # Assert
    assert first is second


def test_a_network_made_again_under_one_name_parses_again() -> None:
    """A PostgreSQL version id is the version's own number, so a network deleted and made
    again under the same name holds a version 1 of its own. The key carries the network's
    creation time, which never moves, so the new network does not read the old model."""
    # Arrange
    held = ParsedNetworks()
    first = held.read_model(_build_document("north", created_at=_WHEN))

    # Act
    remade = _build_document("north", "south", created_at=datetime(2026, 12, 4, tzinfo=UTC))
    second = held.read_model(remade)

    # Assert
    assert second is not first
    assert [component.name for component in second.list_components("Bus")] == ["north", "south"]


class _WatchingDocument(Mapping[str, Any]):
    """Answers whether the model parsed before it was still held when this document's own
    parse began. ``parse_network_without_series`` unpacks the document, and unpacking a
    mapping that is not a dict reads every key through ``__iter__`` first."""

    def __init__(self, document: Mapping[str, Any], watched: weakref.ref[NetworkModel]) -> None:
        self._document = document
        self._watched = watched
        self.was_held_at_parse: bool | None = None

    def __getitem__(self, key: str) -> Any:
        return self._document[key]

    def __iter__(self) -> Iterator[str]:
        if self.was_held_at_parse is None:
            gc.collect()
            self.was_held_at_parse = self._watched() is not None
        return iter(self._document)

    def __len__(self) -> int:
        return len(self._document)


def test_the_previous_model_is_released_before_the_next_parse_starts() -> None:
    """One network's two models never live at once, so the entry goes before the parse of
    the version that replaces it, and no local holds it either."""
    # Arrange
    held = ParsedNetworks()
    first = held.read_model(_build_document("north", version="1"))
    watched = weakref.ref(first)
    del first
    stored = _build_document("north", version="2")
    watching = _WatchingDocument(stored.document, watched)

    # Act
    held.read_model(NetworkDocument(stored.record, watching, ()))

    # Assert
    assert watching.was_held_at_parse is False


class _HeldParse:
    """Stands in for ``parse_network_without_series``: each call waits for ``release``, then
    answers a new model of the document, or raises ``error`` when one is set."""

    def __init__(self, error: Exception | None = None) -> None:
        self.release = threading.Event()
        self.calls = 0
        self.most_held = 0
        self._held = 0
        self._error = error
        self._lock = threading.Lock()

    def __call__(self, document: Mapping[str, Any]) -> NetworkModel:
        with self._lock:
            self.calls += 1
            self._held += 1
            self.most_held = max(self.most_held, self._held)
        self.release.wait(TIMEOUT_SECONDS)
        with self._lock:
            self._held -= 1
        if self._error is not None:
            raise self._error
        return parse_network_without_series(document)


class _WatchedParse(Future[NetworkModel]):
    """Counts the reads that wait for another read's parse."""

    waits = 0

    def result(self, timeout: float | None = None) -> NetworkModel:
        type(self).waits += 1
        return super().result(timeout)


def _hold_parses(monkeypatch: pytest.MonkeyPatch, error: Exception | None = None) -> _HeldParse:
    held = _HeldParse(error)
    monkeypatch.setattr(parsed_networks, "parse_network_without_series", held)
    return held


def _count_waits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(_WatchedParse, "waits", 0)
    monkeypatch.setattr(parsed_networks, "Future", _WatchedParse)


def _read_in_thread(
    networks: ParsedNetworks, stored: NetworkDocument, pool: ThreadPoolExecutor
) -> Future[NetworkModel]:
    return pool.submit(networks.read_model, stored)


def _wait_for_the_second_read(parse: _HeldParse) -> None:
    """Until the second read starts a parse of its own or waits for the first one's."""
    wait_until(lambda: parse.calls + _WatchedParse.waits == 2, "the second read")


def test_two_reads_of_one_version_at_once_share_one_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    parse = _hold_parses(monkeypatch)
    _count_waits(monkeypatch)
    networks = ParsedNetworks()

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = _read_in_thread(networks, _build_document("north"), pool)
        wait_until(lambda: parse.calls == 1, "the first parse")
        second = _read_in_thread(networks, _build_document("north"), pool)
        _wait_for_the_second_read(parse)
        parse.release.set()

    # Assert
    assert parse.calls == 1
    assert first.result() is second.result()


def test_a_failed_parse_reaches_the_read_that_waits_for_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    refusal = RuntimeError("the document cannot be parsed")
    parse = _hold_parses(monkeypatch, error=refusal)
    _count_waits(monkeypatch)
    networks = ParsedNetworks()

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = _read_in_thread(networks, _build_document("north"), pool)
        wait_until(lambda: parse.calls == 1, "the first parse")
        second = _read_in_thread(networks, _build_document("north"), pool)
        _wait_for_the_second_read(parse)
        parse.release.set()

    # Assert
    assert parse.calls == 1
    assert first.exception() is refusal
    assert second.exception() is refusal


def test_a_read_of_another_version_does_not_wait_for_a_parse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    parse = _hold_parses(monkeypatch)
    networks = ParsedNetworks()

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = _read_in_thread(networks, _build_document("north", version="1"), pool)
        wait_until(lambda: parse.calls == 1, "the first parse")
        second = _read_in_thread(networks, _build_document("north", version="2"), pool)
        wait_until(lambda: parse.calls == 2, "the second parse")
        parse.release.set()

    # Assert
    assert parse.most_held == 2
    assert first.result() is not second.result()


def test_reads_at_once_share_one_parse_of_a_network_the_cache_does_not_keep(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    parse = _hold_parses(monkeypatch)
    _count_waits(monkeypatch)
    networks = ParsedNetworks(largest_components=1)
    stored = _build_document("north", "south")

    # Act
    with ThreadPoolExecutor(2) as pool:
        first = _read_in_thread(networks, stored, pool)
        wait_until(lambda: parse.calls == 1, "the first parse")
        second = _read_in_thread(networks, stored, pool)
        _wait_for_the_second_read(parse)
        parse.release.set()

    # Assert
    assert parse.calls == 1
    assert first.result() is second.result()


class _ParseHeldByNetwork:
    """Stands in for ``parse_network_without_series``: each call waits for the release of
    its own network's name."""

    def __init__(self, *networks: str) -> None:
        self.releases = {network: threading.Event() for network in networks}
        self.started: set[str] = set()

    def __call__(self, document: Mapping[str, Any]) -> NetworkModel:
        network = str(document["name"])
        self.started.add(network)
        self.releases[network].wait(TIMEOUT_SECONDS)
        return parse_network_without_series(document)


def test_the_cache_keeps_no_model_while_another_parse_runs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The first read runs on this thread, so no pool thread holds its model."""
    # Arrange
    parse = _ParseHeldByNetwork("first", "second")
    monkeypatch.setattr(parsed_networks, "parse_network_without_series", parse)
    networks = ParsedNetworks()

    with ThreadPoolExecutor(1) as pool:
        second = _read_in_thread(networks, _build_document("north", network="second"), pool)
        wait_until(lambda: "second" in parse.started, "the second parse")
        parse.releases["first"].set()

        # Act
        watched = weakref.ref(networks.read_model(_build_document("north", network="first")))
        gc.collect()
        is_first_held = watched() is not None
        parse.releases["second"].set()

    # Assert
    assert is_first_held is False
    assert second.result() is networks.read_model(_build_document("north", network="second"))
