"""The ImportStore outbound (driven) port: the record of a network file import, kept
apart from runs because an import solves nothing and names no stored version."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ImportOutcome, ImportRequest, ImportStatus, NetworkImport, RecordResult


class ImportStore(Protocol):
    """Every write but ``submit`` raises ImportNotFoundError for an id nobody submitted."""

    def submit(self, request: ImportRequest) -> NetworkImport:
        """Record an import as queued, under a new id."""
        ...

    def get(self, import_id: str) -> NetworkImport:
        """Raises ImportNotFoundError if absent."""
        ...

    def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult:
        """Claims the import for one workflow; ``DUPLICATE`` means another holds it and
        nothing may be enqueued."""
        ...

    def mark_running(self, import_id: str) -> ImportStatus:
        """Answers the status the import holds after the write. A finished import stays
        finished, and a repeated start keeps the first ``started_at``."""
        ...

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        """No recorded outcome is ever replaced."""
        ...
