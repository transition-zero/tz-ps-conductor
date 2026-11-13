from __future__ import annotations

from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings


class GitSettings(WarehouseSettings):
    git_path: str | None = None
    """The git a ``GIT`` warehouse runs, such as one bundled with the desktop app, in place
    of the one on the path."""


class NonVersionedSettings(WarehouseSettings):
    pass
