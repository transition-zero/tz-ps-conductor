"""The ImportStore outbound (driven) port: the record of a network file import, kept
apart from runs because an import solves nothing and names no stored version."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ImportRequest, NetworkImport


class ImportStore(Protocol):
    def submit(self, request: ImportRequest) -> NetworkImport:
        """Record an import as queued, under a new id."""
        ...

    def get(self, import_id: str) -> NetworkImport:
        """Raises ImportNotFoundError if absent."""
        ...
