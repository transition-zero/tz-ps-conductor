from __future__ import annotations

from typing import Final

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_solver_sienna.runtime import MINIMUM_SOLVE_MEMORY_LIMIT_BYTES

DEFAULT_RUNTIME_MEMORY_LIMIT_BYTES: Final = 4 * 1024**3


class SiennaConfig(BaseModel):
    """The config document's ``sienna`` section."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    container_cli: str | None = None
    """The container CLI to run the runtime image with, in place of the search for
    ``docker`` and then ``podman`` on ``PATH``."""

    runtime_memory_limit_bytes: int = Field(
        default=DEFAULT_RUNTIME_MEMORY_LIMIT_BYTES, ge=MINIMUM_SOLVE_MEMORY_LIMIT_BYTES
    )
    """The runtime container's memory limit. A runtime that runs as a subprocess, as in the
    Sienna image, inherits the solve process's limit instead."""
