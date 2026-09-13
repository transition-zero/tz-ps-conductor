"""The fsspec bridge commits on close, which the port's own write path does not."""

from __future__ import annotations

import pytest
from tz_ps_models import ObjectKey
from tz_ps_ports import ObjectStore
from tz_ps_ports.object_store_filesystem import ObjectStoreFileSystem

KEY = ObjectKey("run/1/series.parquet")


def test_the_port_leaves_no_object_when_a_write_raises(object_store: ObjectStore) -> None:
    with pytest.raises(RuntimeError), object_store.open_for_write(KEY) as stream:
        stream.write(b"partial")
        raise RuntimeError("the solve died here")

    assert object_store.exists(KEY) is False


def test_the_bridge_commits_on_close_even_after_a_failure(object_store: ObjectStore) -> None:
    """Pinned, not endorsed. A caller whose write raises must discard the key itself,
    because close carries no exception state and DuckDB closes from its own runtime."""
    writing = ObjectStoreFileSystem(object_store)._open(f"objectstore://{KEY}", mode="wb")
    writing.write(b"partial")
    writing.close()

    assert object_store.exists(KEY) is True
