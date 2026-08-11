"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root builds the URL from
``state_path()``, as a posix path, rather than adding a property here."""

from __future__ import annotations

from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

DEFAULT_ROOT_PATH = "~/tz_ps_composer"
STATE_DIRECTORY = "state"
JOBS_DATABASE = "jobs"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    # A directory for a local deployment; a server DSN once Postgres exists.
    root_path: str = DEFAULT_ROOT_PATH

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    def state_path(self) -> Path:
        return self.resolved_root_path() / STATE_DIRECTORY

    def jobs_url(self) -> str:
        # as_posix, or the url carries backslashes on Windows.
        return f"sqlite:///{(self.state_path() / f'{JOBS_DATABASE}.sqlite').as_posix()}"
