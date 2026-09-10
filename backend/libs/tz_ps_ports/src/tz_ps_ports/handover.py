"""A handover is one network in the object store, as two objects: a JSON document that
holds everything except the long series, and a parquet table that holds the series.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_models import ObjectKey

from tz_ps_ports.object_store import ObjectStore, ObjectStoreFactory


@dataclass(frozen=True)
class HandoverNetworkKeys:
    """The recorded form. A DBOS checkpoint writes its value down and reads it back, so
    it can hold keys and never a live store."""

    network_document: ObjectKey
    series_table: ObjectKey

    def stores_from(self, objects: ObjectStoreFactory) -> HandoverNetworkStores:
        return HandoverNetworkStores(
            network_document=objects.store_for(self.network_document),
            series_table=objects.store_for(self.series_table),
        )


@dataclass(frozen=True)
class HandoverNetworkStores:
    """The live form, which crosses the Solver port.

    Two open stores and not two keys: a key means something only inside one store, so
    the two halves of one address travel together and a caller cannot pair the wrong
    two.
    """

    network_document: ObjectStore
    series_table: ObjectStore

    def keys(self) -> HandoverNetworkKeys:
        return HandoverNetworkKeys(
            network_document=self.network_document.key,
            series_table=self.series_table.key,
        )
