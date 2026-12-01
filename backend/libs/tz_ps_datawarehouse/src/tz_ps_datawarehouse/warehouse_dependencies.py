"""What a warehouse factory takes: where the records go, and the collaborators a backend
needs to hold them."""

from __future__ import annotations

from dataclasses import dataclass, field

from tz_ps_ports import ObjectStore

from tz_ps_datawarehouse.config import StorageConfig
from tz_ps_datawarehouse.log_cap import LogCap


@dataclass(frozen=True)
class WarehouseDependencies:
    """One argument for the three factories that build a warehouse, so a backend that
    comes to need another collaborator takes it here and no signature changes again."""

    storage: StorageConfig

    object_store: ObjectStore
    """Where a backend that keeps no file of its own puts a stored workflow version's
    module. The file-backed kinds keep theirs in the project directory and never read it."""

    log_cap: LogCap = field(default_factory=LogCap)
