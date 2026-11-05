"""The Solver contract — pure, synchronous per-framework compute."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Protocol, runtime_checkable

from tz_ps_models import FailureReason, HandoverKeys, LogLine, SolveOptions

from tz_ps_ports.network_handover import NetworkHandover
from tz_ps_ports.object_store import ObjectStore


@dataclass(frozen=True)
class SolveLimits:
    """How much memory a solve may use on this machine, and where it puts what does not
    fit.

    ``spill_directory`` is local scratch space and never a storage address: it is where
    a query spills, and where an object is staged for a reader that opens a path.
    Nothing here names DuckDB, so a solver that uses something else still has a budget.
    """

    memory_limit_bytes: int
    spill_directory: Path
    solve_memory_limit_bytes: int | None = None
    """What the whole solve process may use, ``None`` for no limit. A solver compares its
    size estimate with it."""

    visible_memory_bytes: int | None = None
    """The memory of the machine, or of its container. A solver with no limit compares its
    size estimate with it."""


DEFAULT_LOG_POLL_SECONDS = 1.0
DEFAULT_START_UP_SECONDS = 300.0
DEFAULT_WRITING_SECONDS = 60.0
DEFAULT_GRACE_SECONDS = 30.0


@dataclass(frozen=True)
class RuntimeAllowances:
    """What a solver that starts a solver runtime as a subprocess needs to know about the
    process it starts. A solver that starts none ignores it."""

    solve_memory_limit_bytes: int | None = None
    """How much the solve process may grow, which a runtime it starts inherits, or ``None``
    when no limit applies. It is not ``SolveLimits.memory_limit_bytes``, the queries' limit."""

    start_up_seconds: float = DEFAULT_START_UP_SECONDS
    """From the runtime's launch until it starts solving."""

    writing_seconds: float = DEFAULT_WRITING_SECONDS
    """From when the runtime starts writing its results until it exits."""

    maximum_solve_seconds: float | None = None
    """How long the runtime may solve when the run sets no time limit; ``None`` for no
    limit."""

    grace_seconds: float = DEFAULT_GRACE_SECONDS
    """How long a runtime ended for overrunning has after SIGTERM before SIGKILL."""


@dataclass(frozen=True)
class SolverDependencies:
    object_store: ObjectStore

    limits: SolveLimits | None = None
    """A budget for a solve that runs in this process, and ``None`` when there is none.

    ``SolveLimits`` is a fact about this machine, and a solver that submits its work
    elsewhere does not run on this machine. A remote solver therefore takes ``None``,
    because the service it submits to decides its own memory and this process cannot
    enforce a number against it. A local solver takes ``None`` to mean no limit, and
    then uses what the machine has.
    """

    log_poll_seconds: float = DEFAULT_LOG_POLL_SECONDS
    """How often a solver that collects its output passes the new lines to
    ``SolveRequest.log``."""

    runtime_allowances: RuntimeAllowances = RuntimeAllowances()

    config: Mapping[str, object] = field(default_factory=dict)
    """The config document's section named for the solver's framework, as written. The
    solver checks it: no other package knows what a framework's settings are."""

    storage_root: Path | None = None
    """The same in the API process and in each of its solve processes, unlike
    ``limits.spill_directory``. A solver that leaves a runtime outside its process names
    its owner with it, so the API process can find what a solve process left."""


class SolverLog(Protocol):
    def write(self, lines: Sequence[LogLine]) -> None:
        """Keep ``lines`` after every line this solve wrote before.

        An implementer must accept a call from any thread and must not raise: a solve
        does not fail because its output could not be kept.
        """
        ...


class _DiscardedLog:
    def write(self, lines: Sequence[LogLine]) -> None:
        pass


class SolveCancellation(Protocol):
    def is_cancelled(self) -> bool:
        """An implementer may read storage, so a solver asks at most once per poll. It
        must not raise: a solve does not fail because the answer could not be read.
        """
        ...


class _NeverCancelled:
    def is_cancelled(self) -> bool:
        return False


@dataclass(frozen=True)
class SolveRequest:
    solve_id: str
    """Names this piece of work, and the caller owns it. It must stay the same across
    every retry of one solve, and it must differ between any two solves that may write
    different results. A run id serves; a uuid made per attempt does not.
    ``tz_ps_runner`` passes the run id."""

    params: Mapping[str, object]
    input_handover: NetworkHandover

    output_handover: NetworkHandover
    """Where this solve writes its work. The runner makes both keys, so a solver derives
    none and never calls ``as_record``. A retried attempt is given the handover its
    predecessor was given, which is what makes the write repeatable."""

    log: SolverLog = _DiscardedLog()
    """Where the solver writes its output while it solves, for this attempt alone. A
    solver may ignore it."""

    log_context: Mapping[str, str] = field(default_factory=dict)
    """The ids each log record of this solve names, as ``set_log_context`` takes them. A
    solver that solves in another process sets them there."""

    cancellation: SolveCancellation = _NeverCancelled()
    """A solver that can stop part way may ask it while it solves. When it answers
    True, the solver stops, writes no output handover and raises
    ``SolveCancelledError``. A solver may ignore it."""

    def build_record(self, framework: str) -> SolveRequestRecord:
        return SolveRequestRecord(
            framework=framework,
            solve_id=self.solve_id,
            params=dict(self.params),
            input_handover=self.input_handover.as_record(),
            output_handover=self.output_handover.as_record(),
            log_context=dict(self.log_context),
        )

    @classmethod
    def build_from_record(
        cls, record: SolveRequestRecord, object_store: ObjectStore, log: SolverLog
    ) -> SolveRequest:
        return cls(
            solve_id=record.solve_id,
            params=record.params,
            input_handover=NetworkHandover.build_from_record(record.input_handover, object_store),
            output_handover=NetworkHandover.build_from_record(record.output_handover, object_store),
            log=log,
            log_context=record.log_context,
        )


@dataclass(frozen=True)
class SolveRequestRecord:
    """A solve request for a solve that runs in another process or on another machine:
    keys and values only, so it can travel as JSON. ``framework`` says which solver takes
    it."""

    framework: str
    solve_id: str
    params: dict[str, object]
    input_handover: HandoverKeys
    output_handover: HandoverKeys
    log_context: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class SolvedResponse:
    kind: Literal["solved"] = "solved"


@dataclass(frozen=True)
class SolveErrorResponse:
    reason: FailureReason
    detail: str | None = None
    kind: Literal["solve_error"] = "solve_error"


@dataclass(frozen=True)
class TransientSolveErrorResponse:
    detail: str
    kind: Literal["transient_solve_error"] = "transient_solve_error"


SolveResponse = SolvedResponse | SolveErrorResponse | TransientSolveErrorResponse
"""How a solve that ran elsewhere responds, as JSON can carry it: that ``Solver.solve``
returned, or which of the port's two errors it raised. ``kind`` tells them apart."""


class Solver(Protocol):
    # The framework this solver handles; the registry keys on it at discovery.
    framework: str

    def is_provisioned(self) -> bool:
        """Whether the solver runtime is ready. Must be side-effect free."""
        ...

    def solve(self, request: SolveRequest) -> NetworkHandover:
        """Compute, write the output handover, and return it.

        Read the input handover through the two streams it answers. Write the two streams
        of ``request.output_handover`` and return it.

        A write through a handover commits when its stream closes, so a solve that then
        raises must call ``discard()`` on the output handover itself.

        Write the network metadata, the status, the timesteps and the statics into the
        document object. Write every per-timestep series into the parquet object, one
        row per number, with the columns ``tz_ps_models.SERIES_COLUMNS`` names, in that
        order. Parquet is the contract and a writer is not.

        Values covering the whole horizon are constants and stay in the document: they
        have no snapshot axis.

        Raise ``SolveError(reason, detail)`` for a domain failure. ``detail`` is
        optional except for ``FailureReason.UNKNOWN``, which requires one.

        Raise ``TransientSolveError(detail)`` when the failure is environmental and a
        retry may succeed. Anything else is treated as permanent.
        """
        ...


@runtime_checkable
class SolveOptionsBuilder(Protocol):
    """A solver whose choices depend on the machine it runs on. A solver that is not one
    takes the framework's declared options as they stand."""

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        """``declared`` narrowed to what this machine can honour, such as the solvers
        licensed there. Called per request, so it must read the machine once, at creation,
        never here."""
        ...


@runtime_checkable
class ProvisioningGuide(Protocol):
    """A solver that can say how to provision its runtime on this machine."""

    def find_provisioning_remedy(self) -> str | None:
        """The remedy for a runtime that is not provisioned, such as the command that
        provisions it, or None when there is nothing to say. Side-effect free."""
        ...


@runtime_checkable
class Provisioner(Protocol):
    """A solver that can install its runtime on this machine, which
    ``tz-ps-composer provision <framework>`` asks it to do."""

    def provision(self) -> None:
        """Install the runtime so that ``is_provisioned()`` answers True, or raise
        ``ProvisioningError`` naming what failed. Leave nothing that ``is_provisioned()``
        would count when it fails."""
        ...


@runtime_checkable
class StoppableSolver(Protocol):
    """A solver that starts something which outlives a solve unless it is ended."""

    def stop(self) -> None:
        """End everything this solver started that still runs, and return once it has ended
        or the solver's own grace period has passed. Record no outcome: a stop is not a
        cancel, and the durable runner solves a stopped run again when it next starts."""
        ...


@runtime_checkable
class DetachedRuntimeSolver(Protocol):
    """A solver whose runtime does not end with the solve process, such as a container that
    the container daemon owns. The process that starts solve processes calls both."""

    def discard_solve_runtimes(self, solve_id: str) -> None:
        """End every runtime that the solve ``solve_id`` started on this machine and that
        still runs. Called after each solve process ends, however it ended. Must not raise."""
        ...

    def discard_left_runtimes(self) -> None:
        """End every runtime that an earlier process left running for this storage root.
        Call it before any solve of this process starts: it ends a running solve's runtime
        too. Must not raise."""
        ...


SolverFactory = Callable[[SolverDependencies], Solver]
"""Creates one solver, given everything it needs for every solve it will run.

The registry loads this from the ``tz_ps_runner.solvers`` entry-point group and calls
it once. A caller of ``tz_ps_runner`` must never need to know a solver's memory limit,
so nothing about the machine travels with a solve call.
"""
