"""The ResultStore outbound (driven) port: the bytes behind a ``ResultRef``.

Adapters: ``adapters.outbound.in_memory_result_store`` (v1), an object-store
(GCS/S3/parquet) adapter later.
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
