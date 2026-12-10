"""How much memory a solve and the measures job may use, and where each spills.

Not the warehouse's setting. When a solve runs on another machine the warehouse and the
solver are two processes with two memory limits (#208 Part 2).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar

from pydantic import ConfigDict, Field, StrictBool, model_validator
from tz_ps_models import Config
from tz_ps_ports import SolveLimits

from tz_ps_conductor.errors import InvalidConfigError

MAXIMUM_QUERY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Do not import the warehouse's constant of the same value: the two settings are
separate so that a deployment can move one and not the other."""

QUERY_LIMITS_PER_SOLVE_LIMIT = 4
SMALLEST_DERIVED_SOLVE_LIMIT_BYTES = 268_435_456
"""256 MiB: start-up refuses a derived limit below it, as a sign the machine is too small."""

MOST_OF_THE_VISIBLE_MEMORY = 0.8
"""The share of the visible memory a derived limit never goes above, whatever
``solve_memory_fraction`` is."""

SOLVE_LIMIT_FLOOR_BYTES = 4_294_967_296
"""4 GiB: the least a solve gets by default, unless that is more than 80% of the visible
memory. The 80% is fixed, whatever ``solve_memory_fraction`` is."""

DEFAULT_MEASURES_LIMIT_BYTES = 2_147_483_648
"""2 GiB: what the measures job's process gets by default, unless that is more than 80% of
the visible memory. A fixed figure and not a share of the machine, so a large machine does
not give the job more (owner, 2026-12-10)."""

MEASURES_BACKFILL_PROCESSES = 1
"""The one solve-sized process the scheduled jobs' queue runs beside the solves, which
each derived solve limit leaves room for."""

SPILL_DIRECTORY = "solve-spill"
SOLVE_PROCESS_DIRECTORY = "solve-processes"


@dataclass(frozen=True)
class MemoryLimits:
    solve_memory_limit_bytes: int | None
    """``None`` is no limit."""

    memory_limit_bytes: int
    visible_memory_bytes: int

    measures_memory_limit_bytes: int
    """What the measures job's process may use. Always a limit, even where a solve has
    none: the user starts no such job."""

    measures_query_limit_bytes: int
    """What that process's queries may use before they spill."""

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

    def build_measures_limits_in(self, spill_directory: Path) -> SolveLimits:
        return SolveLimits(
            self.measures_query_limit_bytes,
            spill_directory,
            self.measures_memory_limit_bytes,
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

    measures_memory_limit_bytes: int | None = Field(default=None, ge=QUERY_LIMITS_PER_SOLVE_LIMIT)
    """What the process of the measures job may use, which is not what a solve may use.

    Left unset, it is the lower of 2 GiB and 80% of the visible memory. The job works out
    the statistics of a stored version that lacks them, and the user starts it and waits for
    nothing, so it keeps a limit of its own however large the machine is, and
    ``solve_memory_unlimited`` does not remove it. Its queries get a quarter of it."""

    solve_memory_fraction: float = Field(default=0.8, ge=0.1, le=0.95)
    """The share of the visible memory that every running solve and the measures backfill
    together may use, when ``solve_memory_limit_bytes`` is unset. A solve gets at least
    4 GiB, within 80% of the visible memory, so all the solves together may use more than
    this."""

    solve_memory_unlimited: StrictBool = False
    """No limit on what a solve process may use: a solve larger than the machine uses swap.
    The queries still spill, at a limit worked out from the visible memory, and
    ``solve_memory_fraction`` is ignored. The measures job keeps its own limit."""

    tidy_up_pause_multiple: float = Field(default=1.0, ge=0.0)
    """How long a tidy-up job's firing leaves its queue slot free, as a multiple of the
    time it works. At 1.0 the job works for half of ``tidy_up_seconds`` and uses half of
    one core."""

    tidy_up_seconds: float = Field(default=120.0, gt=0.0)
    """The window one firing of a tidy-up job takes parts in, which the pause multiple
    narrows. Below the five minutes between firings, so one firing's parts do not queue in
    front of the next firing."""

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
        solve_limit = self._calculate_solve_limit(worker_concurrency, visible_memory_bytes)
        measures_limit = self._calculate_measures_limit(visible_memory_bytes)
        return MemoryLimits(
            solve_limit,
            self._calculate_query_limit(solve_limit, visible_memory_bytes),
            visible_memory_bytes,
            measures_limit,
            _calculate_a_quarter(measures_limit),
        )

    def _calculate_solve_limit(
        self, worker_concurrency: int, visible_memory_bytes: int
    ) -> int | None:
        """``None`` is no limit."""
        if self.solve_memory_unlimited:
            self._validate_one_solve_at_a_time(worker_concurrency)
            return None
        if self.solve_memory_limit_bytes is not None:
            return self.solve_memory_limit_bytes
        return self._derive_solve_limit(worker_concurrency, visible_memory_bytes)

    def _validate_one_solve_at_a_time(self, worker_concurrency: int) -> None:
        if worker_concurrency > 1:
            raise InvalidConfigError(
                "compute.solve_memory_unlimited needs one solve at a time, not "
                f"durable.worker_concurrency ({worker_concurrency})"
            )

    def _derive_solve_limit(self, worker_concurrency: int, visible_memory_bytes: int) -> int:
        budget = int(self.solve_memory_fraction * visible_memory_bytes)
        floor = min(SOLVE_LIMIT_FLOOR_BYTES, int(MOST_OF_THE_VISIBLE_MEMORY * visible_memory_bytes))
        solve_limit = max(budget // (worker_concurrency + MEASURES_BACKFILL_PROCESSES), floor)
        if solve_limit < SMALLEST_DERIVED_SOLVE_LIMIT_BYTES:
            raise InvalidConfigError(
                f"a solve would get {solve_limit} bytes, below the "
                f"{SMALLEST_DERIVED_SOLVE_LIMIT_BYTES} it needs: "
                f"compute.solve_memory_fraction ({self.solve_memory_fraction}) of the "
                f"{visible_memory_bytes} bytes this process can see, shared by "
                f"durable.worker_concurrency ({worker_concurrency}) solves and the measures "
                "backfill; lower the "
                "concurrency or set compute.solve_memory_limit_bytes"
            )
        return solve_limit

    def _calculate_query_limit(self, solve_limit: int | None, visible_memory_bytes: int) -> int:
        if self.memory_limit_bytes is None:
            # With no solve limit, derived as from one, with the visible memory in its place.
            return _calculate_a_quarter(
                solve_limit if solve_limit is not None else visible_memory_bytes
            )
        if solve_limit is not None:
            _validate_query_limit_below_solve_limit(
                solve_limit, self.memory_limit_bytes, InvalidConfigError
            )
        return self.memory_limit_bytes

    def _calculate_measures_limit(self, visible_memory_bytes: int) -> int:
        if self.measures_memory_limit_bytes is not None:
            return self.measures_memory_limit_bytes
        return min(
            DEFAULT_MEASURES_LIMIT_BYTES,
            int(MOST_OF_THE_VISIBLE_MEMORY * visible_memory_bytes),
        )


def _calculate_a_quarter(limit_bytes: int) -> int:
    """What a process's queries may use inside its own limit, up to 1 GiB."""
    return min(MAXIMUM_QUERY_LIMIT_BYTES, limit_bytes // QUERY_LIMITS_PER_SOLVE_LIMIT)


def _validate_query_limit_below_solve_limit(
    solve_limit: int, query_limit: int, error_type: type[ValueError]
) -> None:
    # Below it, a query fails on the solve's limit before its own limit can spill it.
    if solve_limit <= query_limit:
        raise error_type(
            f"solve_memory_limit_bytes ({solve_limit}) must be above "
            f"memory_limit_bytes ({query_limit})"
        )
