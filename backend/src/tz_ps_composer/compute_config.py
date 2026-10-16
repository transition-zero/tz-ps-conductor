"""How much memory a solve may use, and where it spills.

Not the warehouse's setting. When a solve runs on another machine the warehouse and the
solver are two processes with two memory limits (#208 Part 2).
"""

from __future__ import annotations

from pathlib import Path
from typing import ClassVar

from pydantic import ConfigDict, model_validator
from tz_ps_models import Config
from tz_ps_ports import SolveLimits

DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Do not import the warehouse's constant of the same value: the two settings are
separate so that a deployment can move one and not the other."""

DEFAULT_SOLVE_MEMORY_LIMIT_BYTES = 4_294_967_296
"""4 GiB."""

SPILL_DIRECTORY = "solve-spill"
SOLVE_PROCESS_DIRECTORY = "solve-processes"


class ComputeConfig(Config):
    key: ClassVar[str] = "compute"

    model_config = ConfigDict(extra="forbid", frozen=True)

    memory_limit_bytes: int = DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES
    """What a solve's queries over a handover may use before they write to disk instead.

    Left unset, DuckDB takes about 80% of the machine, so a large query grows until the
    operating system stops the process."""

    solve_memory_limit_bytes: int = DEFAULT_SOLVE_MEMORY_LIMIT_BYTES
    """What one solve's process may use. Each solve runs in a process of its own, so one
    that goes over this fails alone."""

    @model_validator(mode="after")
    def _refuse_a_solve_limit_at_or_below_the_query_limit(self) -> ComputeConfig:
        # Below it, a query fails on the solve's limit before its own limit can spill it.
        if self.solve_memory_limit_bytes <= self.memory_limit_bytes:
            raise ValueError(
                f"solve_memory_limit_bytes ({self.solve_memory_limit_bytes}) must be above "
                f"memory_limit_bytes ({self.memory_limit_bytes})"
            )
        return self

    def build_limits(self, root: Path) -> SolveLimits:
        """``root`` is the storage root, which is where local scratch space sits."""
        return self.build_limits_in(root / SPILL_DIRECTORY)

    def build_limits_in(self, spill_directory: Path) -> SolveLimits:
        return SolveLimits(self.memory_limit_bytes, spill_directory)
