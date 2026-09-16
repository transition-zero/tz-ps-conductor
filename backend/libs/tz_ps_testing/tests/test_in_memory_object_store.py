"""The in-memory store the warehouse and the solver test against, held to the same
contract as a real adapter."""

from __future__ import annotations

import pytest
from tz_ps_ports import ObjectStore
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.object_store_contract import ObjectStoreContract


class TestInMemoryObjectStore(ObjectStoreContract):
    @pytest.fixture()
    def object_store(self) -> ObjectStore:
        return InMemoryObjectStore()
