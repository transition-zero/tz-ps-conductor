from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from tz_ps_datawarehouse import NetworkNotFoundError, NetworkWarehouse
from tz_ps_datawarehouse.renames import RenameTimeline
from tz_ps_models import NetworkKey, NetworkRef, Run, StoredVersionInput


@dataclass(frozen=True)
class RunNetworkNames:
    timeline: RenameTimeline
    networks: NetworkWarehouse
    _created_at: dict[NetworkKey, datetime | None] = field(
        default_factory=dict, compare=False, repr=False
    )

    def find_current_reference(self, run: Run) -> NetworkRef | None:
        """None for a run of a handover, which names no stored network."""
        held = run.input
        if not isinstance(held, StoredVersionInput):
            return None
        reference = held.network
        key = NetworkKey(project=reference.project, name=reference.name)
        moved = self.timeline.find_current_key(key, as_of=run.created_at)
        if moved is None or not self._holds_the_network_of_run(moved, run):
            return reference
        return reference.model_copy(update={"project": moved.project, "name": moved.name})

    def _holds_the_network_of_run(self, key: NetworkKey, run: Run) -> bool:
        """A network created after the run took its name from a deleted one, so the rename
        that moved that name moved another network, not the run's. A name that holds no
        network reads as the run's, because the run's own network may be the deleted one."""
        created_at = self._read_created_at(key)
        return created_at is None or created_at <= run.created_at

    def _read_created_at(self, key: NetworkKey) -> datetime | None:
        if key not in self._created_at:
            self._created_at[key] = self._find_created_at(key)
        return self._created_at[key]

    def _find_created_at(self, key: NetworkKey) -> datetime | None:
        try:
            return self.networks.get_record(key).created_at
        except NetworkNotFoundError:
            return None
