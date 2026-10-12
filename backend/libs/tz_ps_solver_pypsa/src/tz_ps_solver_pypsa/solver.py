"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from tz_ps_models import FailureReason, LogLine, LogSource, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
    SolveError,
    SolveOptionsBuilder,
    Solver,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.solve_options import SOLVER

from tz_ps_solver_pypsa._optimize_call import build_optimize_arguments, describe_optimize_call
from tz_ps_solver_pypsa._solve_log import discard_left_scratch_files

if TYPE_CHECKING:
    import linopy
    import pypsa

    from tz_ps_solver_pypsa.statics import SolvedNetwork

_OPTIMAL_STATUS = "ok"


def _is_pypsa_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


def _read_installed_solvers() -> tuple[str, ...]:
    """linopy reads which solvers are installed and licensed when it is imported."""
    if importlib.util.find_spec("linopy") is None:
        return ()
    import linopy

    return tuple(linopy.available_solvers)


def _as_failure_reason(condition: str) -> FailureReason:
    # Covers "infeasible_or_unbounded": HiGHS presolve cannot always split the two.
    if condition.startswith("infeasible"):
        return FailureReason.INFEASIBLE
    return FailureReason.SOLVER_ERROR


def _clear_highs_log_file(linopy_model: linopy.Model | None) -> None:
    """HiGHS holds ``log_fn`` open for the life of its instance, which linopy keeps. An
    empty ``log_file`` closes it, so the file can be deleted on Windows. pypsa has no
    model when ``optimize`` raised before building one."""
    highs = linopy_model.solver_model if linopy_model is not None else None
    if highs is not None:
        highs.setOptionValue("log_file", "")


class PyPSASolver(Solver, SolveOptionsBuilder):
    framework = FRAMEWORK_NAME

    def __init__(self, dependencies: SolverDependencies) -> None:
        # The runner gives this solver both handovers and a handover holds its own store,
        # so `dependencies.object_store` has nothing to do here.
        self._limits = dependencies.limits
        self._log_poll_seconds = dependencies.log_poll_seconds
        # The composition root creates this once, before the durable runtime can resume
        # a solve. Without limits the logs are in the system temp directory, which other
        # processes share, so nothing is swept there.
        if self._limits is not None:
            discard_left_scratch_files(self._limits.spill_directory)
        self._installed_solvers = _read_installed_solvers()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        return declared.build_with_allowed_values(SOLVER, self._installed_solvers)

    def is_provisioned(self) -> bool:
        return _is_pypsa_importable()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        from tz_ps_solver_pypsa._input_handover import read_input_handover
        from tz_ps_solver_pypsa._solve_log import collect_solve_output
        from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network

        read = read_input_handover(request.input_handover, self._limits)
        arguments = build_optimize_arguments(request.params)
        request.log.write(
            [
                LogLine(
                    at=datetime.now(UTC),
                    source=LogSource.COMPOSER,
                    text=describe_optimize_call(arguments),
                )
            ]
        )
        scratch = self._limits.spill_directory if self._limits is not None else None
        with collect_solve_output(request.log, scratch, self._log_poll_seconds) as log_file:
            seconds = self._optimize(read.network, log_file, arguments)
        outcome = SolveMeasurements(self._get_objective(read.network), seconds)
        return self._write_output_handover(
            request, build_solved_network(read.model, read.network, outcome)
        )

    def _write_output_handover(
        self, request: SolveRequest, solved: SolvedNetwork
    ) -> NetworkHandover:
        from tz_ps_solver_pypsa._output_handover import write_output_handover

        try:
            write_output_handover(request.output_handover, solved, self._limits)
        except Exception:
            # A write through a handover commits when its stream closes, so a half
            # written object outlives the failure unless this takes it back out.
            request.output_handover.discard()
            raise
        return request.output_handover

    def _get_objective(self, pypsa_network: pypsa.Network) -> float:
        """pypsa types the objective optional, so an absent one is a fault."""
        objective = pypsa_network.objective
        if objective is None:
            raise SolveError(
                FailureReason.SOLVER_ERROR, detail="pypsa solved but reported no objective"
            )
        return float(objective)

    def _optimize(
        self, pypsa_network: pypsa.Network, log_file: Path, arguments: Mapping[str, Any]
    ) -> float:
        """Returns the wall-clock seconds the solve took, which nothing else reports.

        ``log_to_console`` stays at its default: the server's console keeps the solver's
        output as well as ``log_fn``.
        """
        started = time.monotonic()
        try:
            status, condition = pypsa_network.optimize(**arguments, log_fn=str(log_file))
        finally:
            _clear_highs_log_file(pypsa_network.model)
        if status != _OPTIMAL_STATUS:
            raise SolveError(
                _as_failure_reason(condition), detail=f"pypsa solve {status}: {condition}"
            )
        return time.monotonic() - started
