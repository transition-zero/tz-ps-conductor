"""The ResultStore seam — the bytes behind a ResultRef.

An outbound port with two methods: ``put`` the results and get a ref, ``get``
the results back from a ref. v1 is an in-memory dict; a later adapter puts them
in object storage (GCS/S3/parquet) behind the same two methods.
"""

from __future__ import annotations

import threading
import uuid
from typing import Protocol, runtime_checkable

from tz_ps_runner.types import ResultRef


class UnknownResultError(KeyError):
    """Raised when a ResultRef does not resolve to stored results."""

    def __init__(self, ref: ResultRef) -> None:
        super().__init__(f"no results stored for ref {ref.key!r}")
        self.ref = ref


@runtime_checkable
class ResultStore(Protocol):
    def put(self, results: object) -> ResultRef:
        """Store results and return an opaque reference to them."""
        ...

    def get(self, ref: ResultRef) -> object:
        """Resolve a reference to its stored results, or raise UnknownResultError."""
        ...


class InMemoryResultStore(ResultStore):
    """Process-local ResultStore. Results live only for the process lifetime."""

    def __init__(self) -> None:
        self._results: dict[str, object] = {}
        self._lock = threading.Lock()

    def put(self, results: object) -> ResultRef:
        key = uuid.uuid4().hex
        with self._lock:
            self._results[key] = results
        return ResultRef(key=key)

    def get(self, ref: ResultRef) -> object:
        with self._lock:
            if ref.key not in self._results:
                raise UnknownResultError(ref)
            return self._results[ref.key]
