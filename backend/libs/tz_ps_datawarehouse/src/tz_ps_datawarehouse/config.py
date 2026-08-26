"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``url_for()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

DEFAULT_ROOT_PATH = "~/tz_ps_composer"
STATE_DIRECTORY = "state"
RESULTS_DIRECTORY = "results"
JOBS_DATABASE = "jobs"


class WarehouseKind(StrEnum):
    # Spelt out rather than auto(), which would lowercase the member name.
    NON_VERSIONED = "NON_VERSIONED"
    GIT = "GIT"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    # A directory for a local deployment; a server DSN once Postgres exists.
    warehouse_kind: WarehouseKind = WarehouseKind.NON_VERSIONED
    """GIT is never inferred from the machine: choosing it imports the
    directory into git, one way, so it has to be asked for."""

    root_path: str = DEFAULT_ROOT_PATH

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    def state_path(self) -> Path:
        return self.resolved_root_path() / STATE_DIRECTORY

    def jobs_url(self) -> str:
        return self.url_for(JOBS_DATABASE)

    def results_path(self) -> Path:
        return self.resolved_root_path() / RESULTS_DIRECTORY

    def url_for(self, database: str) -> str:
        # as_posix, or the url carries backslashes on Windows.
        return f"sqlite:///{(self.state_path() / f'{database}.sqlite').as_posix()}"
