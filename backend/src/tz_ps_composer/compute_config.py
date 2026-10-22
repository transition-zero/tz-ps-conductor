"""How much memory a solve may use, and where it spills.

Not the warehouse's setting. When a solve runs on another machine the warehouse and the
solver are two processes with two memory limits (#208 Part 2).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, ClassVar

from pydantic import BaseModel, ConfigDict, Field, model_validator
from tz_ps_models import Config
from tz_ps_ports import (
    DEFAULT_START_UP_SECONDS,
    DEFAULT_WRITING_SECONDS,
    RuntimeAllowances,
    SolveLimits,
)

DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Do not import the warehouse's constant of the same value: the two settings are
separate so that a deployment can move one and not the other."""

SOLVE_LIMIT_PER_QUERY_LIMIT = 4
"""A solve limit left out is this many times the query limit: 4 GiB with the default."""

DEFAULT_SOLVE_GRACE_SECONDS = 30.0

SPILL_DIRECTORY = "solve-spill"
SOLVE_PROCESS_DIRECTORY = "solve-processes"


class RuntimeAllowanceConfig(BaseModel):
    """How long a solver runtime may take over each stretch of a solve; a solver that starts
    no runtime ignores it."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    start_up_seconds: float = Field(default=DEFAULT_START_UP_SECONDS, gt=0)
    writing_seconds: float = Field(default=DEFAULT_WRITING_SECONDS, gt=0)
    maximum_solve_seconds: float | None = Field(default=None, gt=0)
    """Applies only to a run that sets no time limit of its own."""


class ComputeConfig(Config):
    key: ClassVar[str] = "compute"

    model_config = ConfigDict(extra="forbid", frozen=True)

    memory_limit_bytes: int = DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES
    """What a solve's queries over a handover may use before they write to disk instead.

    Left unset, DuckDB takes about 80% of the machine, so a large query grows until the
    operating system stops the process."""

    solve_memory_limit_bytes: int = SOLVE_LIMIT_PER_QUERY_LIMIT * DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES

    solve_grace_seconds: float = Field(default=DEFAULT_SOLVE_GRACE_SECONDS, gt=0)
    """How long a cancel or a stop waits after SIGTERM before it kills what a solve
    started."""

    runtime_allowances: RuntimeAllowanceConfig = RuntimeAllowanceConfig()

    @model_validator(mode="before")
    @classmethod
    def _normalise_a_left_out_solve_limit(cls, data: Any) -> Any:
        # A fixed default would refuse a document that raised only the query limit.
        if not isinstance(data, dict) or "solve_memory_limit_bytes" in data:
            return data
        query_limit = data.get("memory_limit_bytes", DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES)
        if not isinstance(query_limit, int):
            return data
        return {**data, "solve_memory_limit_bytes": SOLVE_LIMIT_PER_QUERY_LIMIT * query_limit}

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

    def build_runtime_allowances(self) -> RuntimeAllowances:
        held = self.runtime_allowances
        return RuntimeAllowances(
            solve_memory_limit_bytes=self.solve_memory_limit_bytes,
            start_up_seconds=held.start_up_seconds,
            writing_seconds=held.writing_seconds,
            maximum_solve_seconds=held.maximum_solve_seconds,
            grace_seconds=self.solve_grace_seconds,
        )
