"""The ImportStore outbound (driven) port: the record of a network file import, kept
apart from runs because an import solves nothing and names no stored version."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ImportOutcome, ImportRequest, ImportStatus, NetworkImport, RecordResult


class ImportStore(Protocol):
    """Every write but ``submit`` raises ImportNotFoundError for an id nobody submitted. A
    dispatch raises NulCharacterError, writing nothing, when ``workflow_id`` holds the NUL
    character."""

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

    def record_redispatch(self, import_id: str, held_by: str, workflow_id: str) -> RecordResult:
        """Moves the claim to ``workflow_id`` in one write, and only while ``held_by``
        holds it and the import has no outcome; ``DUPLICATE`` means it moved nothing and
        nothing may be enqueued."""
        ...

    def list_pending_dispatches(self) -> list[NetworkImport]:
        """The imports with no outcome, in submission order, each carrying the workflow
        dispatched for it, or None when no dispatch ever claimed it. Must not filter on
        the workflow id: an import nothing claimed is one the start-up sweep must submit."""
        ...

    def mark_running(self, import_id: str) -> ImportStatus:
        """Answers the status the import holds after the write. A finished import stays
        finished, and a repeated start keeps the first ``started_at``."""
        ...

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        """No recorded outcome is ever replaced."""
        ...


class AsyncImportStore(Protocol):
    """Each method keeps the contract that ``ImportStore`` documents for its namesake."""

    async def submit(self, request: ImportRequest) -> NetworkImport: ...

    async def get(self, import_id: str) -> NetworkImport: ...

    async def record_dispatch(self, import_id: str, workflow_id: str) -> RecordResult: ...

    async def record_redispatch(
        self, import_id: str, held_by: str, workflow_id: str
    ) -> RecordResult: ...

    async def list_pending_dispatches(self) -> list[NetworkImport]: ...

    async def mark_running(self, import_id: str) -> ImportStatus: ...

    async def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult: ...
