"""One solve: the input handover in, PyPSA in between, the output handover out."""

from __future__ import annotations

import gc
import importlib
import importlib.util
import logging
import time
from collections.abc import Collection, Mapping
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import pandas as pd
from tz_ps_models import FailureReason, LogLine, LogSource
from tz_ps_ports import MeasuresRequest, SolveError, SolveLimits, SolveRequest, SolverLog
from tz_ps_pypsa.run_warnings import STOCHASTIC_SHADOW_PRICES_NOT_REPORTED
from tz_ps_pypsa.solve_options import ASSIGN_ALL_DUALS, HIGHS, LIMITS_AS_BOUNDS, SPARSE_KIRCHHOFF
from tz_ps_solver_support import write_output_handover, write_run_values

from tz_ps_solver_pypsa._constraint_values import build_constraint_values
from tz_ps_solver_pypsa._custom_constraints import (
    AddedConstraint,
    CompiledConstraints,
    add_compiled_constraints,
    build_constraint_metadata,
    build_global_constraint_metadata,
    compile_constraints,
    has_duals,
)
from tz_ps_solver_pypsa._fix_methods import list_ticked_fixes, update_with_fixes, write_fix_log
from tz_ps_solver_pypsa._input_handover import InputNetwork, read_input_handover
from tz_ps_solver_pypsa._limits_as_bounds import update_limits_as_bounds
from tz_ps_solver_pypsa._measures import build_measure_values, list_measure_names
from tz_ps_solver_pypsa._optimize_call import (
    build_optimize_arguments,
    build_solver_banner,
    describe_optimize_call,
    find_default_algorithm,
)
from tz_ps_solver_pypsa._size_estimate import build_memory_warning
from tz_ps_solver_pypsa._solve_log import collect_solve_output
from tz_ps_solver_pypsa._sparse_kirchhoff import SPARSE_KIRCHHOFF as SPARSE_KIRCHHOFF_CHOSEN
from tz_ps_solver_pypsa._stochastic_scenarios import (
    SHADOW_PRICES_NOT_REPORTED,
    build_scenario_keys,
    validate_optimize_of_stochastic_scenarios,
)
from tz_ps_solver_pypsa.statics import FixedInputs, SolveMeasurements, build_solved_network

if TYPE_CHECKING:
    import linopy
    import pypsa

logger = logging.getLogger(__name__)

# This module is the solve runtime a solve process imports before its memory limit, so
# Gurobi's library reserves its memory then, as the other solve libraries do. A gurobipy
# that is found but cannot load must not fail a solve by another solver.
if importlib.util.find_spec("gurobipy") is not None:
    try:
        importlib.import_module("gurobipy")
    except Exception:
        logger.warning("gurobipy cannot be imported, so Gurobi cannot solve here", exc_info=True)

_OPTIMAL_CONDITION = "optimal"


def solve_handover(
    request: SolveRequest,
    limits: SolveLimits | None,
    log_poll_seconds: float,
    highs_algorithms: Collection[str],
) -> None:
    read = read_input_handover(request.input_handover, limits)
    validate_optimize_of_stochastic_scenarios(
        read.network, read.model, list_ticked_fixes(request.params)
    )
    is_stochastic = read.network.has_scenarios
    compiled = compile_constraints(read.model, read.model.constraints)
    added: list[AddedConstraint] = []
    arguments = build_optimize_arguments(
        request.params,
        default_algorithm=find_default_algorithm(read.network, highs_algorithms),
    )
    # PyPSA raises when it is asked for every dual of a network that holds scenarios and a
    # GlobalConstraint. It still assigns the bus prices when it is not asked.
    leaves_shadow_prices_out = is_stochastic and not read.network.global_constraints.empty
    if leaves_shadow_prices_out:
        arguments[ASSIGN_ALL_DUALS] = False
    request.log.write(
        [
            LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=text)
            for text in (describe_optimize_call(arguments), build_solver_banner(arguments))
            if text is not None
        ]
    )
    # Both are declared for HiGHS only, which validate_params holds at submission.
    is_highs = arguments["solver_name"] == HIGHS
    limits_as_bounds = is_highs and request.params.get(LIMITS_AS_BOUNDS) is True
    sparse_kirchhoff = is_highs and request.params.get(SPARSE_KIRCHHOFF) is not False
    # The estimate is fitted to PyPSA's own build. It overstates limits_as_bounds' peak, so
    # that run is not warned; with sparse_kirchhoff it overstates only a meshed AC network's.
    if not limits_as_bounds:
        warning = (
            build_memory_warning(
                read.network, limits.solve_memory_limit_bytes, limits.visible_memory_bytes
            )
            if limits is not None
            else None
        )
        if warning is not None:
            request.log.write([warning])
    limits_log = request.log if limits_as_bounds else None
    scratch = limits.spill_directory if limits is not None else None
    with collect_solve_output(request.log, scratch, log_poll_seconds) as log_file:
        seconds = _optimize(
            read.network,
            log_file,
            {**arguments, **_build_extra_functionality(compiled, added, limits_log)},
            sparse_kirchhoff=sparse_kirchhoff,
        )
    reports_duals = has_duals(read.network.model)
    outcome = SolveMeasurements(
        _get_objective(read.network),
        seconds,
        {
            **build_constraint_metadata(read.network, added),
            # A GlobalConstraint of a network with scenarios is a row for each scenario,
            # and the metadata holds one value for a constraint.
            **({} if is_stochastic else build_global_constraint_metadata(read.network)),
            **(
                {STOCHASTIC_SHADOW_PRICES_NOT_REPORTED: SHADOW_PRICES_NOT_REPORTED}
                if leaves_shadow_prices_out and reports_duals
                else {}
            ),
        },
        objective_constant=float(read.network.objective_constant or 0.0),
        has_duals=reports_duals,
    )
    keeps_run_values = request.output_handover.run_values is not None
    constraint_values = (
        build_constraint_values(read.network, added)
        if keeps_run_values and not is_stochastic
        else None
    )
    added.clear()
    _clear_model(read.network)
    logger.info(
        "run %r solved: objective %s in %.3f seconds",
        request.solve_id,
        outcome.objective,
        outcome.seconds,
    )
    solved = build_solved_network(
        read.model, read.network, outcome, _update_with_ticked_fixes(request, read)
    )
    if keeps_run_values:
        run_values = build_measure_values(read.network, scenarios=build_scenario_keys(read.model))
        if constraint_values is not None and not constraint_values.empty:
            run_values = pd.concat([run_values, constraint_values], ignore_index=True)
        solved = replace(solved, run_values=run_values, measures=list_measure_names())
    write_output_handover(request.output_handover, solved, limits)


def _update_with_ticked_fixes(request: SolveRequest, read: InputNetwork) -> FixedInputs | None:
    """Before the measures, so they read the capacities the version holds, as a backfill
    does."""
    ticked = list_ticked_fixes(request.params)
    if not ticked:
        return None
    write_fix_log(request, ticked)
    return update_with_fixes(read.model, read.network, ticked, is_solved_here=True)


def write_measures_of_solved(request: MeasuresRequest, limits: SolveLimits | None) -> None:
    read = read_input_handover(request.handover, limits, keeps_results=True)
    write_run_values(
        request.handover,
        build_measure_values(read.network, request.measures, build_scenario_keys(read.model)),
        list_measure_names(request.measures),
        limits,
    )


def _get_objective(pypsa_network: pypsa.Network) -> float:
    """pypsa types the objective optional, so an absent one is a fault."""
    objective = pypsa_network.objective
    if objective is None:
        raise SolveError(
            FailureReason.SOLVER_ERROR, detail="pypsa solved but reported no objective"
        )
    return float(objective)


def _clear_model(pypsa_network: pypsa.Network) -> None:
    """Frees the linopy model and the solver instance it keeps, which together hold most of
    the solve's peak, before the output handover is built. PyPSA has already copied the
    solution and the duals it assigns onto the network's frames, so nothing later reads
    ``n.model``. The model's own reference cycles hold its arrays until a collection."""
    pypsa_network.model.solver = None
    del pypsa_network.model
    gc.collect()


def _optimize(
    pypsa_network: pypsa.Network,
    log_file: Path,
    arguments: Mapping[str, Any],
    *,
    sparse_kirchhoff: bool,
) -> float:
    """Returns the wall-clock seconds the solve took, which nothing else reports.

    ``log_to_console`` stays at its default: the server's console keeps the solver's
    output as well as ``log_fn``.
    """
    started = time.monotonic()
    chosen = SPARSE_KIRCHHOFF_CHOSEN.set(sparse_kirchhoff)
    try:
        status, condition = pypsa_network.optimize(**arguments, log_fn=str(log_file))
    finally:
        SPARSE_KIRCHHOFF_CHOSEN.reset(chosen)
        _clear_highs_log_file(pypsa_network.model, arguments.get("solver_name", HIGHS))
    if condition != _OPTIMAL_CONDITION:
        raise SolveError(_as_failure_reason(condition), detail=f"pypsa solve {status}: {condition}")
    return time.monotonic() - started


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


def _build_extra_functionality(
    compiled: CompiledConstraints, added: list[AddedConstraint], limits_log: SolverLog | None
) -> dict[str, Any]:
    """Nothing for a network holding no constraint and keeping its limit rows, so its call
    is the one it always was. ``added`` receives each constraint as the model takes it.
    ``limits_log`` is given when the run chose ``limits_as_bounds``, which must follow
    every other row."""
    if not compiled.constraints and limits_log is None:
        return {}

    def add_to_model(network: pypsa.Network, snapshots: pd.Index) -> None:
        added.extend(add_compiled_constraints(network, snapshots, compiled))
        if limits_log is not None:
            summary = update_limits_as_bounds(network.model).summary
            limits_log.write(
                [LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=summary)]
            )

    return {"extra_functionality": add_to_model}
