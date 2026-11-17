"""An adapter checkpoints each step, so an ``ExportOutcome`` is written down and read back."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ExportOutcome


class ExportSteps(Protocol):
    """Satisfied structurally by ``tz_ps_composer.NetworkExports``."""

    def mark_running(self, export_id: str) -> None: ...

    def write_export_file(self, export_id: str) -> ExportOutcome:
        """Report a failure rather than raising it: an escape would leave the export
        running for good. Run again after an interruption, it writes the file again."""
        ...

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        """Record the outcome, and only then delete what the write read."""
        ...
