"""An adapter checkpoints each step, so an ``ImportOutcome`` is written down and read back."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ImportOutcome


class ImportSteps(Protocol):
    """Satisfied structurally by ``tz_ps_composer.NetworkImports``."""

    def mark_running(self, import_id: str) -> None: ...

    def import_staged_file(self, import_id: str) -> ImportOutcome:
        """Report a failure rather than raising it: an escape would leave the import
        running for good. Run again after an interruption, it reads the staged file
        again."""
        ...

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        """Record the outcome, and only then delete the staged file."""
        ...
