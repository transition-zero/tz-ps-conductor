"""The ResultStore outbound (driven) port: the bytes behind a ``ResultRef``.

Adapters: ``adapters.outbound.in_memory_result_store`` (v1), an object-store
(GCS/S3/parquet) adapter later.
"""

from __future__ import annotations

from typing import Protocol

from tz_ps_runner.domain.types import ResultRef


class ResultStore(Protocol):
    def put(self, results: object) -> ResultRef: ...

    def get(self, ref: ResultRef) -> object:
        """Resolve a ref to its results, or raise UnknownResultError."""
        ...
