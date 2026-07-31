from __future__ import annotations

from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

DEFAULT_ROOT_PATH = "~/tz_ps_composer"


class WarehouseConfig(Config):
    key: ClassVar[str] = "warehouse"

    kind: Literal["JSON"] = "JSON"
    root_path: str = DEFAULT_ROOT_PATH

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()
