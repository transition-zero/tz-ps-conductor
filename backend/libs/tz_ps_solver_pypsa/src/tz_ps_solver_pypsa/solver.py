"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
import time
from collections.abc import Mapping, Sequence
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
from tz_ps_pypsa.solve_options import HIGHS, METHOD, PYPSA_SOLVE_OPTIONS, SOLVER

from tz_ps_solver_pypsa._optimize_call import build_optimize_arguments, describe_optimize_call
from tz_ps_solver_pypsa._solve_log import discard_left_scratch_files

if TYPE_CHECKING:
    import linopy
    import pandas as pd
    import pypsa

    from tz_ps_solver_pypsa._custom_constraints import CompiledConstraint

_OPTIMAL_STATUS = "ok"


def _is_pypsa_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


def _read_licensed_solvers() -> tuple[str, ...]:
    """``linopy.available_solvers`` is only what is installed; a commercial solver there
    may have no licence and fail at the solve."""
    if importlib.util.find_spec("linopy") is None:
        return ()
    import linopy

    return tuple(linopy.licensed_solvers)


def _read_accepted_highs_methods() -> tuple[str, ...]:
    """A HiGHS built without a method's features refuses it, and linopy ignores the
    refusal and solves with the default, so only a method a throwaway instance accepts
    is offered."""
    if importlib.util.find_spec("highspy") is None:
        return ()
    import highspy

    highs = highspy.Highs()  # type: ignore[no-untyped-call]
    highs.setOptionValue("output_flag", False)
    declared = PYPSA_SOLVE_OPTIONS.get_option(METHOD).allowed_values or ()
    return tuple(
        method
        for method in declared
        if highs.setOptionValue("solver", method) == highspy.HighsStatus.kOk
    )


def _as_failure_reason(condition: str) -> FailureReason:
    # Covers "infeasible_or_unbounded": HiGHS presolve cannot always split the two.
    if condition.startswith("infeasible"):
        return FailureReason.INFEASIBLE
    if condition == "time_limit":
        return FailureReason.TIMED_OUT
    return FailureReason.SOLVER_ERROR


def _clear_highs_log_file(linopy_model: linopy.Model | None, solver_name: object) -> None:
    """HiGHS holds ``log_fn`` open for the life of its instance, which linopy keeps. An
    empty ``log_file`` closes it, so the file can be deleted on Windows. pypsa has no
    model when ``optimize`` raised before building one, and another solver's model has
    no ``setOptionValue``."""
    if solver_name != HIGHS or linopy_model is None:
        return
    highs = linopy_model.solver_model
    if highs is not None:
        highs.setOptionValue("log_file", "")


def _build_extra_functionality(compiled: Sequence[CompiledConstraint]) -> dict[str, Any]:
    """Nothing for a network holding no constraint, so its call is the one it always was."""
    if not compiled:
        return {}
    from tz_ps_solver_pypsa._custom_constraints import add_compiled_constraints

    def add_to_model(network: pypsa.Network, snapshots: pd.Index) -> None:
        add_compiled_constraints(network, snapshots, compiled)

    return {"extra_functionality": add_to_model}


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
        self._licensed_solvers = _read_licensed_solvers()
        self._highs_methods = _read_accepted_highs_methods()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        return declared.build_with_allowed_values(
            SOLVER, self._licensed_solvers
        ).build_with_allowed_values(METHOD, self._highs_methods)

    def is_provisioned(self) -> bool:
        return _is_pypsa_importable()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        from tz_ps_solver_support import write_output_handover

        from tz_ps_solver_pypsa._custom_constraints import (
            build_constraint_metadata,
            compile_constraints,
        )
        from tz_ps_solver_pypsa._input_handover import read_input_handover
        from tz_ps_solver_pypsa._solve_log import collect_solve_output
        from tz_ps_solver_pypsa.statics import SolveMeasurements, build_solved_network

        read = read_input_handover(request.input_handover, self._limits)
        compiled = compile_constraints(read.network, read.model.constraints)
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
            seconds = self._optimize(
                read.network, log_file, {**arguments, **_build_extra_functionality(compiled)}
            )
        outcome = SolveMeasurements(
            self._get_objective(read.network),
            seconds,
            build_constraint_metadata(read.network, compiled),
        )
        write_output_handover(
            request.output_handover,
            build_solved_network(read.model, read.network, outcome),
            self._limits,
        )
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
            _clear_highs_log_file(pypsa_network.model, arguments.get("solver_name", HIGHS))
        if status != _OPTIMAL_STATUS:
            raise SolveError(
                _as_failure_reason(condition), detail=f"pypsa solve {status}: {condition}"
            )
        return time.monotonic() - started
