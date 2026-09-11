"""A handover is one network in the object store, as two objects: a JSON document that
holds everything except the long series, and a parquet table that holds the series.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_models import ObjectKey

from tz_ps_ports.object_store import ObjectStore, ObjectStoreFactory


@dataclass(frozen=True)
class NetworkHandoverKeys:
    """The recorded form. An adapter writes this down and reads it back, so it can hold
    keys and never a live store."""

    network_document: ObjectKey
    series_table: ObjectKey

    def build_stores(self, object_store_factory: ObjectStoreFactory) -> NetworkHandoverStores:
        return NetworkHandoverStores(
            network_document_store=object_store_factory.build_store(self.network_document),
            series_table_store=object_store_factory.build_store(self.series_table),
        )


@dataclass(frozen=True)
class NetworkHandoverStores:
    """The live form, which crosses the Solver port.

    Two open stores and not two keys: a key means something only inside one store, so
    the two halves of one address travel together and a caller cannot pair the wrong
    two.
    """

    network_document_store: ObjectStore
    series_table_store: ObjectStore

    @property
    def keys(self) -> NetworkHandoverKeys:
        return NetworkHandoverKeys(
            network_document=self.network_document_store.key,
            series_table=self.series_table_store.key,
        )
