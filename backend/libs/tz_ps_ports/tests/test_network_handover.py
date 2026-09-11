"""A handover has a live form and a recorded form, and each converts to the other."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager
from typing import BinaryIO

from tz_ps_models import ObjectKey
from tz_ps_ports import NetworkHandoverKeys, NetworkHandoverStores, ObjectStore

DOCUMENT = ObjectKey("handover/job-7/1/network.json")

SERIES = ObjectKey("handover/job-7/1/series.parquet")


class _Store:
    """A stub, because tz_ps_testing depends on tz_ps_runner, which depends on this."""

    def __init__(self, key: ObjectKey) -> None:
        self.key = key

    def open_for_read_seekable(self) -> BinaryIO:
        raise NotImplementedError

    def open_for_write(self) -> AbstractContextManager[BinaryIO]:
        raise NotImplementedError

    def exists(self) -> bool:
        return False

    def discard(self) -> None:
        return None


class _Factory:
    def build_store(self, key: ObjectKey) -> ObjectStore:
        return _Store(key)

    def iterate_keys_under(self, prefix: ObjectKey) -> Iterator[ObjectKey]:
        return iter(())


def _keys() -> NetworkHandoverKeys:
    return NetworkHandoverKeys(network_document=DOCUMENT, series_table=SERIES)


def test_stores_carry_the_keys_they_were_built_from() -> None:
    stores = _keys().build_stores(_Factory())

    assert stores.keys == _keys()


def test_each_half_keeps_its_own_key() -> None:
    stores = _keys().build_stores(_Factory())

    assert stores.network_document_store.key == DOCUMENT
    assert stores.series_table_store.key == SERIES


def test_keys_read_back_off_a_pair_of_stores() -> None:
    stores = NetworkHandoverStores(
        network_document_store=_Store(DOCUMENT), series_table_store=_Store(SERIES)
    )

    assert stores.keys == NetworkHandoverKeys(network_document=DOCUMENT, series_table=SERIES)
