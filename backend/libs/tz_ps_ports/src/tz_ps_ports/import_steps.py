"""An adapter checkpoints each step, so an ``ImportOutcome`` is written down and read back."""

from __future__ import annotations

from typing import Protocol

from tz_ps_models import ImportOutcome, ImportStatus


class ImportSteps(Protocol):
    """Satisfied structurally by ``tz_ps_conductor.NetworkImports``. The workflow goes on
    from ``mark_running`` and ``mark_saving`` only while they answer ``running``."""

    def mark_running(self, import_id: str) -> ImportStatus: ...

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        """A failure, or None once the network is read and held in this process for
        ``save_read_network``. Report a failure rather than raising, so it keeps its reason:
        the workflow records an escape from any step after ``mark_running`` as ``unknown``."""
        ...

    def mark_saving(self, import_id: str) -> ImportStatus:
        """An import no longer running drops the network ``read_staged_file`` held."""
        ...

    def save_read_network(self, import_id: str) -> ImportOutcome:
        """Report a failure rather than raising, as ``read_staged_file`` does. A process
        that holds no read network, as after an interruption, reads the staged file again."""
        ...

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        """Record the outcome, and only then delete the staged file. An outcome a cancel
        refused deletes the network it saved, so the name is free, unless the network holds
        a version another write added, up to the delete itself, and then marks the import
        cleaned up. A call that raised is made again with the same outcome, so each part
        must be safe to repeat."""
        ...

    def discard_cancelled_network(self, import_id: str) -> None:
        """The delete ``record_outcome`` makes for a cancelled import, under the same guard,
        for an outcome step that never completed it, and the same mark. Call it only for an
        import whose workflow will not run again, since a save still to come would follow
        the mark. Does nothing for an import that is not cancelled; safe to repeat."""
        ...
