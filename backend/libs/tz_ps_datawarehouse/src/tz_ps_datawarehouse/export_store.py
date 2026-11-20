"""The ExportStore outbound (driven) port: the record of a network file export, kept apart
from runs and imports because an export writes a file and no version."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ExportOutcome, ExportRequest, ExportStatus, NetworkExport, RecordResult


class ExportStore(Protocol):
    """Every call but ``submit`` and ``has_export`` raises ExportNotFoundError for an id nobody
    submitted. A dispatch raises NulCharacterError, writing nothing, when ``workflow_id`` holds
    the NUL character."""

    def submit(self, request: ExportRequest) -> NetworkExport:
        """Record an export as queued, under a new id."""
        ...

    def get(self, export_id: str) -> NetworkExport: ...

    def has_export(self, export_id: str) -> bool: ...

    def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult:
        """Claims the export for one workflow; ``DUPLICATE`` means another holds it and
        nothing may be enqueued."""
        ...

    def record_redispatch(self, export_id: str, held_by: str, workflow_id: str) -> RecordResult:
        """Moves the claim to ``workflow_id`` in one write, and only while ``held_by``
        holds it and the export has no outcome; ``DUPLICATE`` means it moved nothing and
        nothing may be enqueued."""
        ...

    def list_pending_dispatches(self) -> list[NetworkExport]:
        """The exports with no outcome, in submission order, each carrying the workflow
        dispatched for it, or None when no dispatch ever claimed it. Must not filter on
        the workflow id: an export nothing claimed is one the start-up sweep must submit."""
        ...

    def mark_running(self, export_id: str) -> ExportStatus:
        """Answers the status the export holds after the write. A finished export stays
        finished, and a repeated start keeps the first ``started_at``."""
        ...

    def mark_cancelled(self, export_id: str) -> ExportStatus:
        """Ends a queued or running export as cancelled, with no outcome, and answers the
        status it holds after the call. A finished export is left as it is."""
        ...

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult:
        """No recorded outcome is ever replaced. ``CANCELLED`` means a cancel ended the
        export first, which is no fault."""
        ...


class AsyncExportStore(Protocol):
    """Each method keeps the contract that ``ExportStore`` documents for its namesake."""

    async def submit(self, request: ExportRequest) -> NetworkExport: ...

    async def get(self, export_id: str) -> NetworkExport: ...

    async def has_export(self, export_id: str) -> bool: ...

    async def record_dispatch(self, export_id: str, workflow_id: str) -> RecordResult: ...

    async def record_redispatch(
        self, export_id: str, held_by: str, workflow_id: str
    ) -> RecordResult: ...

    async def list_pending_dispatches(self) -> list[NetworkExport]: ...

    async def mark_running(self, export_id: str) -> ExportStatus: ...

    async def mark_cancelled(self, export_id: str) -> ExportStatus: ...

    async def record_outcome(self, export_id: str, outcome: ExportOutcome) -> RecordResult: ...
