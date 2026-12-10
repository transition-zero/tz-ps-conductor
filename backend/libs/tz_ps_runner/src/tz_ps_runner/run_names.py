"""Where the network each run named is now."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_datawarehouse.renames import RenameTimeline
from tz_ps_models import NetworkKey, NetworkRef, Run, StoredVersionInput


@dataclass(frozen=True)
class RunNetworkNames:
    """A listing reads one of these and maps every run through it, because each build of
    the timeline sorts the whole history of renames."""

    timeline: RenameTimeline

    def find_current_ref(self, run: Run) -> NetworkRef | None:
        """The network the run was submitted for, under the name it holds now. None for a
        run of a handover, which names no stored network."""
        held = run.input
        if not isinstance(held, StoredVersionInput):
            return None
        ref = held.network
        key = NetworkKey(project=ref.project, name=ref.name)
        current = self.timeline.find_current_key(key, as_of=run.created_at) or key
        return ref.model_copy(update={"project": current.project, "name": current.name})
