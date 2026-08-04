"""One storage decision, two databases.

Job records and DBOS's workflow checkpoints are kept apart on purpose: DBOS
garbage-collects its own rows, and sharing a database would put job history on
that retention clock.
"""

from __future__ import annotations

from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

DEFAULT_ROOT_PATH = "~/tz_ps_composer"
STATE_DIRECTORY = "state"
JOBS_DATABASE = "jobs"
WORKFLOWS_DATABASE = "dbos"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    # A directory for a local deployment; a server DSN once Postgres exists.
    root_path: str = DEFAULT_ROOT_PATH

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    def state_path(self) -> Path:
        return self.resolved_root_path() / STATE_DIRECTORY

    @property
    def jobs_url(self) -> str:
        return self._url_for(JOBS_DATABASE)

    @property
    def workflows_url(self) -> str:
        return self._url_for(WORKFLOWS_DATABASE)

    def _url_for(self, database: str) -> str:
        return f"sqlite:///{self.state_path() / f'{database}.sqlite'}"

    def prepare(self) -> None:
        """DBOS opens its database without creating parent directories, so this has
        to happen before it launches."""
        self.state_path().mkdir(parents=True, exist_ok=True)
