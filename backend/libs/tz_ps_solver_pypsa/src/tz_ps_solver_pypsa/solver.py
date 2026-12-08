"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
import logging
import os
import sys

from tz_ps_models import SolveOptionChoice, SolveOptions
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
    NetworkHandover,
    SolveOptionsBuilder,
    Solver,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.methods import PF
from tz_ps_pypsa.solve_options import (
    ALGORITHM,
    HIGHS,
    HIGHS_GROUP_SLUG,
    PYPSA_SOLVE_OPTIONS,
    SOLVER,
    SOLVER_LABELS,
    build_algorithm_choices,
    build_algorithm_description,
    build_solver_description,
)
from tz_ps_solver_support import highs_build, openblas_core

from tz_ps_solver_pypsa._solve_log import discard_left_scratch_files

logger = logging.getLogger(__name__)

_GUROBI = "gurobi"


def _is_pypsa_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


def _is_gurobipy_importable() -> bool:
    return importlib.util.find_spec("gurobipy") is not None


def _read_licensed_solvers() -> tuple[str, ...]:
    """``linopy.available_solvers`` is only what is installed; a commercial solver there
    may have no licence and fail at the solve."""
    if importlib.util.find_spec("linopy") is None:
        return ()
    from linopy import solvers

    # Never ask linopy about Gurobi: its probe opens a gurobipy.Env(), which can wait on a
    # licence server, and passes on the size-limited licence the PyPI wheel carries.
    names = [name for name in solvers.available_solvers if name != _GUROBI]
    if not names:
        # No names probes every installed solver, Gurobi included.
        return ()
    try:
        statuses = solvers.check_solver_licenses(*names)
        return tuple(name for name in names if statuses[name].ok)
    except (AttributeError, TypeError, KeyError):
        logger.warning(
            "linopy's licence check is unavailable; offering every installed solver but Gurobi",
            exc_info=True,
        )
        return tuple(names)


def _read_accepted_highs_algorithms() -> tuple[str, ...]:
    """A HiGHS built without an algorithm's features refuses it, and linopy ignores the
    refusal and solves with the default, so only an algorithm a throwaway instance accepts
    is offered."""
    if importlib.util.find_spec("highspy") is None:
        return ()
    import highspy

    highs = highspy.Highs()  # type: ignore[no-untyped-call]
    highs.setOptionValue("output_flag", False)
    declared = PYPSA_SOLVE_OPTIONS.get_option(ALGORITHM).list_allowed_values()
    return tuple(
        algorithm
        for algorithm in declared
        if highs.setOptionValue("solver", algorithm) == highspy.HighsStatus.kOk
    )


class PyPSASolver(Solver, SolveOptionsBuilder, MeasuresWriter):
    framework = FRAMEWORK_NAME
    measures_revision = "1"

    def __init__(self, dependencies: SolverDependencies) -> None:
        if sys.platform == "win32":
            openblas_core.configure_openblas_core(os.environ, openblas_core.has_processor_feature)
        # The runner gives this solver both handovers and a handover holds its own store,
        # so `dependencies.object_store` has nothing to do here.
        self._limits = dependencies.limits
        self._log_poll_seconds = dependencies.log_poll_seconds
        # The composition root creates this once, before the durable runtime can resume
        # a solve. Without limits the logs are in the system temp directory, which other
        # processes share, so nothing is swept there.
        if self._limits is not None:
            discard_left_scratch_files(self._limits.spill_directory)
        self._gurobi_licence_file = dependencies.gurobi_licence_file
        self._licensed_solvers = _read_licensed_solvers()
        self._is_gurobi_installed = _is_gurobipy_importable()
        self._highs_algorithms = _read_accepted_highs_algorithms()
        self._highs_label = highs_build.build_highs_label()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        """Narrows only what ``declared`` holds, because a method that solves nothing
        declares no options."""
        narrowed = declared
        if declared.find_option(SOLVER) is not None:
            narrowed = narrowed.build_with_allowed_values(
                SOLVER,
                self._build_solver_choices(),
                build_solver_description(self._highs_label),
            )
        if declared.find_option(ALGORITHM) is not None:
            narrowed = narrowed.build_with_allowed_values(
                ALGORITHM,
                build_algorithm_choices(self._highs_algorithms),
                build_algorithm_description(self._highs_algorithms),
            )
        return narrowed.build_with_group_label(HIGHS_GROUP_SLUG, self._highs_label)

    def _build_solver_choices(self) -> tuple[SolveOptionChoice, ...]:
        return tuple(
            SolveOptionChoice(value=solver, label=self._find_solver_label(solver))
            for solver in self._list_offered_solvers()
        )

    def _find_solver_label(self, solver: str) -> str | None:
        return self._highs_label if solver == HIGHS else SOLVER_LABELS.get(solver)

    def _list_offered_solvers(self) -> tuple[str, ...]:
        if (
            self._is_gurobi_installed
            and self._gurobi_licence_file is not None
            and os.path.isfile(self._gurobi_licence_file)
        ):
            return (_GUROBI, *self._licensed_solvers)
        return self._licensed_solvers

    def is_provisioned(self) -> bool:
        return _is_pypsa_importable()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        from tz_ps_solver_pypsa._fix_methods import is_fix_method, solve_fix
        from tz_ps_solver_pypsa._power_flow import solve_power_flow
        from tz_ps_solver_pypsa.solve import solve_handover

        if is_fix_method(request.method):
            solve_fix(request, self._limits)
        elif request.method == PF:
            solve_power_flow(request, self._limits, self._log_poll_seconds)
        else:
            solve_handover(request, self._limits, self._log_poll_seconds, self._highs_algorithms)
        return request.output_handover

    def write_measures(self, request: MeasuresRequest) -> None:
        from tz_ps_solver_pypsa.solve import write_measures_of_solved

        write_measures_of_solved(request, self._limits)
