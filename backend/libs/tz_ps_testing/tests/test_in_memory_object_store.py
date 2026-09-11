"""The fake four later stack positions test against, held to the same contract as a
real adapter."""

from __future__ import annotations

import pytest
from tz_ps_ports import ObjectStoreFactory
from tz_ps_testing.in_memory_object_store import InMemoryObjectStoreFactory
from tz_ps_testing.object_store_contract import ObjectStoreContract


class TestInMemoryObjectStore(ObjectStoreContract):
    @pytest.fixture()
    def object_store_factory(self) -> ObjectStoreFactory:
        return InMemoryObjectStoreFactory()
