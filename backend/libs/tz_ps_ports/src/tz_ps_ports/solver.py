"""The Solver contract — pure, synchronous per-framework compute."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from tz_ps_ports.network_handover import NetworkHandoverStores
from tz_ps_ports.object_store import ObjectStoreFactory


@dataclass(frozen=True)
class ComputeLimits:
    """How much memory a solve may use on this machine, and where it puts what does not
    fit.

    ``spill_directory`` is local scratch space and never a storage address: it is where
    a query spills, and where an object is staged for a reader that opens a path.
    Nothing here names DuckDB, so a solver that uses something else still has a budget.
    """

    memory_limit_bytes: int
    spill_directory: Path


@dataclass(frozen=True)
class SolverDependencies:
    object_store_factory: ObjectStoreFactory

    limits: ComputeLimits | None = None
    """A budget for a solve that runs in this process, and ``None`` when there is none.

    ``ComputeLimits`` is a fact about this machine, and a solver that submits its work
    elsewhere does not run on this machine. A remote solver therefore takes ``None``,
    because the service it submits to decides its own memory and this process cannot
    enforce a number against it. A local solver takes ``None`` to mean no limit, and
    then uses what the machine has.
    """


@dataclass(frozen=True)
class SolveRequest:
    solve_id: str
    """Names this piece of work, and the caller owns it. It must stay the same across
    every retry of one solve, and it must differ between any two solves that may write
    different results. A run id serves; a uuid made per attempt does not."""

    params: Mapping[str, object]
    input_handover: NetworkHandoverStores


class Solver(Protocol):
    # The framework this solver handles; the registry keys on it at discovery.
    framework: str

    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def solve(self, request: SolveRequest) -> NetworkHandoverStores:
        """Compute, write the output handover, and return the two stores written to.

        Read the input handover through the two stores the request names. Build the two
        output stores from the ``ObjectStoreFactory`` this solver was created with, and
        write both.

        Derive each output key from ``request.solve_id`` and the input keys, and from
        nothing else. A retried attempt then writes the objects its predecessor wrote,
        and a replayed publish reads what the solve wrote. ``solve_id`` is what keeps two
        solves apart when both read one input handover with different params, which the
        input keys alone cannot do. A uuid or a timestamp made inside the solver breaks
        all three.

        Write the network metadata, the status, the timesteps and the statics into the
        document object. Write every per-timestep series into the parquet object, one
        row per number, with the columns ``tz_ps_models.SERIES_COLUMNS`` names, in that
        order. Parquet is the contract and a writer is not.

        Values covering the whole horizon are constants and stay in the document: they
        have no snapshot axis.

        Raise ``SolveFailure(reason, detail)`` for a domain failure. ``detail`` is
        optional except for ``FailureReason.UNKNOWN``, which requires one.

        Raise ``TransientSolveError(detail)`` when the failure is environmental and a
        retry may succeed. Anything else is treated as permanent.
        """
        ...


SolverFactory = Callable[[SolverDependencies], Solver]
"""Creates one solver, given everything it needs for every solve it will run.

The registry loads this from the ``tz_ps_runner.solvers`` entry-point group and calls
it once. A caller of ``tz_ps_runner`` must never need to know a solver's memory limit,
so nothing about the machine travels with a solve call.
"""
