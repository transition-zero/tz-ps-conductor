"""How much memory a solve may use, and where it spills.

Not the warehouse's setting. When a solve runs on another machine the warehouse and the
solver are two processes with two memory limits (#208 Part 2).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator
from tz_ps_models import Config
from tz_ps_ports import (
    DEFAULT_START_UP_SECONDS,
    DEFAULT_WRITING_SECONDS,
    RuntimeAllowances,
    SolveLimits,
)

from tz_ps_composer.errors import InvalidConfigError

MAXIMUM_QUERY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Do not import the warehouse's constant of the same value: the two settings are
separate so that a deployment can move one and not the other."""

QUERY_LIMITS_PER_SOLVE_LIMIT = 4
SMALLEST_DERIVED_SOLVE_LIMIT_BYTES = 268_435_456
"""256 MiB: start-up refuses a derived limit below it, as a sign the machine is too small."""

SOLVE_LIMIT_FLOOR_BYTES = 4_294_967_296
"""4 GiB: the least a solve gets by default, unless that is more than 80% of the visible
memory. The 80% is fixed, whatever ``solve_memory_fraction`` is."""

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


@dataclass(frozen=True)
class MemoryLimits:
    solve_memory_limit_bytes: int | None
    """``None`` is no limit."""

    memory_limit_bytes: int
    visible_memory_bytes: int

    def build_limits(self, root: Path) -> SolveLimits:
        """``root`` is the storage root, which is where local scratch space sits."""
        return self.build_limits_in(root / SPILL_DIRECTORY)

    def build_limits_in(self, spill_directory: Path) -> SolveLimits:
        return SolveLimits(
            self.memory_limit_bytes,
            spill_directory,
            self.solve_memory_limit_bytes,
            self.visible_memory_bytes,
        )


class ComputeConfig(Config):
    key: ClassVar[str] = "compute"

    model_config = ConfigDict(extra="forbid", frozen=True)

    memory_limit_bytes: int | None = None
    """What a solve's queries over a handover may use before they write to disk instead.

    Left unset, DuckDB takes about 80% of the machine, so a large query grows until the
    operating system stops the process."""

    solve_memory_limit_bytes: int | None = Field(default=None, ge=QUERY_LIMITS_PER_SOLVE_LIMIT)

    solve_grace_seconds: float = Field(default=DEFAULT_SOLVE_GRACE_SECONDS, gt=0)
    """How long a cancel or a stop waits after SIGTERM before it kills what a solve
    started."""

    solve_memory_fraction: float = Field(default=0.8, ge=0.1, le=0.95)
    """The share of the visible memory that every running solve together may use, when
    ``solve_memory_limit_bytes`` is unset. A solve gets at least 4 GiB, within 80% of the
    visible memory, so all the solves together may use more than this."""

    solve_memory_unlimited: StrictBool = False
    """No limit on what a solve process may use: a solve larger than the machine uses swap.
    The queries still spill, at a limit worked out from the visible memory, and
    ``solve_memory_fraction`` is ignored."""

    runtime_allowances: RuntimeAllowanceConfig = RuntimeAllowanceConfig()

    @model_validator(mode="after")
    def _validate_no_limit_without_a_solve_limit(self) -> ComputeConfig:
        if self.solve_memory_unlimited and self.solve_memory_limit_bytes is not None:
            raise ValueError(
                "solve_memory_unlimited and solve_memory_limit_bytes cannot both be set"
            )
        return self

    @model_validator(mode="after")
    def _refuse_a_solve_limit_at_or_below_the_query_limit(self) -> ComputeConfig:
        if self.solve_memory_limit_bytes is not None and self.memory_limit_bytes is not None:
            _validate_query_limit_below_solve_limit(
                self.solve_memory_limit_bytes, self.memory_limit_bytes, ValueError
            )
        return self

    def calculate_memory_limits(
        self, worker_concurrency: int, visible_memory_bytes: int
    ) -> MemoryLimits:
        if self.solve_memory_unlimited:
            if worker_concurrency > 1:
                raise InvalidConfigError(
                    "compute.solve_memory_unlimited needs one solve at a time, not "
                    f"durable.worker_concurrency ({worker_concurrency})"
                )
            query_limit = self.memory_limit_bytes
            if query_limit is None:
                # Derived as from a solve limit, with the visible memory in its place.
                query_limit = min(
                    MAXIMUM_QUERY_LIMIT_BYTES, visible_memory_bytes // QUERY_LIMITS_PER_SOLVE_LIMIT
                )
            return MemoryLimits(None, query_limit, visible_memory_bytes)
        solve_limit = self.solve_memory_limit_bytes
        if solve_limit is None:
            budget = int(self.solve_memory_fraction * visible_memory_bytes)
            floor = min(SOLVE_LIMIT_FLOOR_BYTES, int(0.8 * visible_memory_bytes))
            solve_limit = max(budget // worker_concurrency, floor)
            if solve_limit < SMALLEST_DERIVED_SOLVE_LIMIT_BYTES:
                raise InvalidConfigError(
                    f"a solve would get {solve_limit} bytes, below the "
                    f"{SMALLEST_DERIVED_SOLVE_LIMIT_BYTES} it needs: "
                    f"compute.solve_memory_fraction ({self.solve_memory_fraction}) of the "
                    f"{visible_memory_bytes} bytes this process can see, shared by "
                    f"durable.worker_concurrency ({worker_concurrency}) solves; lower the "
                    "concurrency or set compute.solve_memory_limit_bytes"
                )
        query_limit = self.memory_limit_bytes
        if query_limit is None:
            return MemoryLimits(
                solve_limit,
                min(MAXIMUM_QUERY_LIMIT_BYTES, solve_limit // QUERY_LIMITS_PER_SOLVE_LIMIT),
                visible_memory_bytes,
            )
        _validate_query_limit_below_solve_limit(solve_limit, query_limit, InvalidConfigError)
        return MemoryLimits(solve_limit, query_limit, visible_memory_bytes)

    def build_runtime_allowances(self, memory_limits: MemoryLimits) -> RuntimeAllowances:
        held = self.runtime_allowances
        return RuntimeAllowances(
            solve_memory_limit_bytes=memory_limits.solve_memory_limit_bytes,
            start_up_seconds=held.start_up_seconds,
            writing_seconds=held.writing_seconds,
            maximum_solve_seconds=held.maximum_solve_seconds,
            grace_seconds=self.solve_grace_seconds,
        )


def _validate_query_limit_below_solve_limit(
    solve_limit: int, query_limit: int, error_type: type[ValueError]
) -> None:
    # Below it, a query fails on the solve's limit before its own limit can spill it.
    if solve_limit <= query_limit:
        raise error_type(
            f"solve_memory_limit_bytes ({solve_limit}) must be above "
            f"memory_limit_bytes ({query_limit})"
        )
