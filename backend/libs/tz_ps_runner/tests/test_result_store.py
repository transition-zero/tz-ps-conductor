"""Phase 1: the ResultStore seam — the bytes behind a ResultRef.

put(results) -> ref; get(ref) -> results. v1 is in-memory; later this becomes a
blob/object-store adapter with the same two methods.
"""

from __future__ import annotations

import pytest
from tz_ps_runner import InMemoryResultStore, ResultRef, UnknownResultError


def test_put_returns_a_ref_that_gets_back_the_same_results() -> None:
    store = InMemoryResultStore()
    payload = {"objective": 42.0}

    ref = store.put(payload)

    assert isinstance(ref, ResultRef)
    assert store.get(ref) is payload


def test_distinct_puts_get_distinct_refs() -> None:
    store = InMemoryResultStore()

    ref_a = store.put("a")
    ref_b = store.put("b")

    assert ref_a != ref_b
    assert store.get(ref_a) == "a"
    assert store.get(ref_b) == "b"


def test_get_unknown_ref_raises() -> None:
    store = InMemoryResultStore()

    with pytest.raises(UnknownResultError):
        store.get(ResultRef(key="never-stored"))
