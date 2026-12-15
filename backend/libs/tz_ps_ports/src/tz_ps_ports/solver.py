"""The Solver contract — pure, synchronous per-framework compute."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, Protocol, runtime_checkable

from tz_ps_models import FailureReason, HandoverKeys, LogLine, SolveOptions

from tz_ps_ports.network_handover import NetworkHandover
from tz_ps_ports.object_store import ObjectStore


def _read_nothing_held() -> int:
    """The held memory of a process no limit applies to."""
    return 0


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
    """What the whole process may use, ``None`` for no limit. A solver compares its size
    estimate with it."""

    visible_memory_bytes: int | None = None
    """The memory of the machine, or of its container. A solver with no limit compares its
    size estimate with it."""

    read_held_memory_bytes: Callable[[], int] = field(default=_read_nothing_held)
    """What the process holds already, above what it held when its limit applied. A solver
    that works in parts takes it off the budget of each part. The process that applies the
    limit owns the reader, so a process with no limit answers nothing held."""


DEFAULT_LOG_POLL_SECONDS = 1.0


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

    gurobi_licence_file: Path | None = None
    """The Gurobi licence file this process published for ``gurobipy``, and ``None`` when
    it published none, in which case Gurobi is not offered."""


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

    method: str = field(kw_only=True)
    """The name of one of the methods the framework declares, which ``params`` are the
    options of."""

    def build_record(self, framework: str) -> SolveRequestRecord:
        return SolveRequestRecord(
            framework=framework,
            solve_id=self.solve_id,
            params=dict(self.params),
            method=self.method,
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
            method=record.method,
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
    method: str
    input_handover: HandoverKeys
    output_handover: HandoverKeys
    log_context: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class MeasuresRequest:
    """Work out measures of a network that was solved before, without solving it again."""

    solve_id: str
    """Names the work as ``SolveRequest.solve_id`` does; ``tz_ps_runner`` passes the measures
    work id ``build_measures_work_id`` makes from the network key and the version."""

    measures: frozenset[str]
    """The names to compute, each one the framework declares."""

    handover: NetworkHandover
    """The solved version, as ``NetworkWarehouse.write_handover`` writes it, outputs
    included. Its run values object is where the measures go."""

    log: SolverLog = _DiscardedLog()

    log_context: Mapping[str, str] = field(default_factory=dict)

    cancellation: SolveCancellation = _NeverCancelled()

    def build_record(self, framework: str) -> MeasuresRequestRecord:
        return MeasuresRequestRecord(
            framework=framework,
            solve_id=self.solve_id,
            measures=tuple(sorted(self.measures)),
            handover=self.handover.as_record(),
            log_context=dict(self.log_context),
        )

    @classmethod
    def build_from_record(
        cls, record: MeasuresRequestRecord, object_store: ObjectStore, log: SolverLog
    ) -> MeasuresRequest:
        return cls(
            solve_id=record.solve_id,
            measures=frozenset(record.measures),
            handover=NetworkHandover.build_from_record(record.handover, object_store),
            log=log,
            log_context=record.log_context,
        )


@dataclass(frozen=True)
class MeasuresRequestRecord:
    framework: str
    solve_id: str
    measures: tuple[str, ...]
    handover: HandoverKeys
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

        Read the input handover through the two streams it answers. Write the streams of
        ``request.output_handover`` and return it.

        A write through a handover commits when its stream closes, so a solve that then
        raises must call ``discard()`` on the output handover itself.

        Write the network metadata, the status, the timesteps and the statics into the
        document object. Write every per-timestep series into the parquet object, one
        row per number, with the columns ``tz_ps_models.SERIES_COLUMNS`` names, in that
        order. Parquet is the contract and a writer is not.

        Values covering the whole horizon are constants and stay in the document: they
        have no snapshot axis.

        When the output handover has a run values object, write it, in
        ``tz_ps_models.RUN_VALUES_COLUMNS``, with no rows for a solve that computed none.

        Raise ``SolveError(reason, detail)`` for a domain failure. ``detail`` is
        optional except for ``FailureReason.UNKNOWN``, which requires one.

        Raise ``TransientSolveError(detail)`` when the failure is environmental and a
        retry may succeed. Anything else is treated as permanent.

        A solver that runs the solve elsewhere raises ``SolveStoppedError`` when the stop
        of this process ends it. A caller must let it pass, and record no outcome for it.
        """
        ...


@runtime_checkable
class SolveOptionsBuilder(Protocol):
    """A solver whose choices depend on the machine it runs on. A solver that is not one
    takes the framework's declared options as they stand."""

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        """``declared`` narrowed to what this machine can honour, such as the solvers
        licensed there. Called per request, so it must read the machine once, at creation. It
        may check whether a path it already holds exists, and it must not probe a solver."""
        ...


SolverFactory = Callable[[SolverDependencies], Solver]
"""Creates one solver, given everything it needs for every solve it will run.

The registry loads this from the ``tz_ps_runner.solvers`` entry-point group and calls
it once. A caller of ``tz_ps_runner`` must never need to know a solver's memory limit,
so nothing about the machine travels with a solve call.
"""


@runtime_checkable
class MeasuresWriter(Protocol):
    """A solver that can work out measures of a network it solved before."""

    @property
    def measures_revision(self) -> str:
        """Changed whenever how this solver works out a measure changes, so the measures
        backfill tries again each measure it could not work out under another. Empty only
        for a solver that cannot work out measures, which the backfill then leaves out."""
        ...

    def write_measures(self, request: MeasuresRequest) -> None:
        """Compute ``request.measures`` off the solved network the handover's topology and
        series hold, with the framework's own calculation, and write them, alone, into the
        handover's run values object, as ``Solver.solve`` writes its run values: in
        ``RUN_VALUES_COLUMNS``, naming every measure computed under
        ``COMPUTED_MEASURES_KEY``, one with no rows included.

        Raise as ``Solver.solve`` raises.
        """
        ...
