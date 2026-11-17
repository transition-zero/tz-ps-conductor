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

    def list_cancelled_to_clean_up(self) -> list[NetworkImport]:
        """The cancelled imports not marked cleaned up, in submission order. The start-up
        sweep reads it to delete a network whose cancel's clean-up never ran."""
        ...

    def mark_running(self, import_id: str) -> ImportStatus:
        """Answers the status the import holds after the write, in phase ``reading`` when
        it runs. A finished import stays finished, and a repeated start keeps the first
        ``started_at``."""
        ...

    def mark_saving(self, import_id: str) -> ImportStatus:
        """Moves a running import to phase ``saving``, and answers the status it holds
        after the call. An import that is not running is left as it is."""
        ...

    def mark_cancelled(self, import_id: str) -> ImportStatus:
        """Ends a queued or running import as cancelled, with no outcome, and answers the
        status it holds after the call. A finished import is left as it is."""
        ...

    def mark_cleaned_up(self, import_id: str) -> None:
        """Records that nothing is left to delete for a cancelled import: its network was
        deleted, kept for a version another write added, or never saved. An import that is
        not cancelled is left as it is, and a repeat keeps the first mark."""
        ...

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult:
        """No recorded outcome is ever replaced. ``CANCELLED`` means a cancel ended the
        import first, which is no fault."""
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

    async def list_cancelled_to_clean_up(self) -> list[NetworkImport]: ...

    async def mark_running(self, import_id: str) -> ImportStatus: ...

    async def mark_saving(self, import_id: str) -> ImportStatus: ...

    async def mark_cancelled(self, import_id: str) -> ImportStatus: ...

    async def mark_cleaned_up(self, import_id: str) -> None: ...

    async def record_outcome(self, import_id: str, outcome: ImportOutcome) -> RecordResult: ...
