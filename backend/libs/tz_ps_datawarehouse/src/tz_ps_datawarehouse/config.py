from __future__ import annotations

import shutil
from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

DEFAULT_ROOT_PATH = "~/tz_ps_composer"


class WarehouseConfig(Config):
    key: ClassVar[str] = "warehouse"

    kind: Literal["JSON", "GIT"] | None = None
    root_path: str = DEFAULT_ROOT_PATH

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    def resolved_kind(self) -> Literal["JSON", "GIT"]:
        """Unset, GIT if the `git` binary is available, JSON otherwise."""
        if self.kind is not None:
            return self.kind
        return "GIT" if shutil.which("git") is not None else "JSON"
