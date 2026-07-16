"""The ResultStore outbound (driven) port.

The bytes behind a ``ResultRef``: ``put`` the results and get a ref, ``get`` the
results back from a ref. The producer of results (the local solver, or a remote
worker) stashes them here and mints a ref; the ref then rides inside the
``Outcome`` while the payload stays put.

Adapters implementing this port: ``adapters.outbound.in_memory_result_store``
(v1), an object-store (GCS/S3/parquet) adapter later.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from tz_ps_runner.domain.types import ResultRef


@runtime_checkable
class ResultStore(Protocol):
    def put(self, results: object) -> ResultRef:
        """Store results and return an opaque reference to them."""
        ...

    def get(self, ref: ResultRef) -> object:
        """Resolve a reference to its stored results, or raise UnknownResultError."""
        ...
