"""How much memory a solve running in this process may use, and where it spills.

Not the warehouse's setting. When a solve runs on another machine the warehouse and the
solver are two processes with two memory limits (#208 Part 2).
"""

from __future__ import annotations

from pathlib import Path
from typing import ClassVar

from pydantic import ConfigDict
from tz_ps_models import Config
from tz_ps_ports import ComputeLimits

DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Do not import the warehouse's constant of the same value: the two settings are
separate so that a deployment can move one and not the other."""

SPILL_DIRECTORY = "solve-spill"


class ComputeConfig(Config):
    key: ClassVar[str] = "compute"

    model_config = ConfigDict(extra="forbid", frozen=True)

    memory_limit_bytes: int = DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES
    """What a solve's queries over a handover may use before they write to disk instead.

    Left unset, DuckDB takes about 80% of the machine, so a large query grows until the
    operating system stops the process."""

    def build_limits(self, root: Path) -> ComputeLimits:
        """``root`` is the storage root, which is where local scratch space sits."""
        return ComputeLimits(self.memory_limit_bytes, root / SPILL_DIRECTORY)
