"""One solve: the input handover in, Calliope in between, the output handover out."""

from __future__ import annotations

import itertools
import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Final

import calliope.model
import pandas as pd
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.capacities import CAPACITY_FAMILIES
from tz_ps_calliope.export import CalliopeModelDefinition, SeriesKey, build_model_definition
from tz_ps_calliope.methods import CALLIOPE_METHODS, OPERATE
from tz_ps_calliope.registry import load_registry
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME, list_network_problems
from tz_ps_calliope.run_warnings import CAPACITIES_NOT_FIXED
from tz_ps_calliope.solve_options import FIX_OPTIMAL_CAPACITIES
from tz_ps_files_calliope.calliope_model import build_calliope_model
from tz_ps_files_calliope.constraint_refusals import UnresolvedConstraintsError
from tz_ps_files_calliope.custom_constraints import (
    CompiledConstraint,
    build_compiled_constraints,
    build_constraint_data,
    build_constraint_math,
)
from tz_ps_models import (
    HAS_RESULTS,
    OBJECTIVE,
    SOLVE_TIME,
    FailureReason,
    LogLine,
    LogSource,
    NetworkModel,
    build_fix_applied_key,
)
from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveError, SolveLimits, SolveRequest
from tz_ps_solver_support import (
    HeldSeries,
    SolvedNetwork,
    SolvedParameter,
    WideFrame,
    build_output_document,
    open_connection,
    open_handover_series,
    open_run_value_parts,
    read_input_document,
    read_wide_frames,
    write_output_handover,
    write_output_handover_through,
    write_run_values,
)

from tz_ps_solver_calliope._constraint_values import build_constraint_values
from tz_ps_solver_calliope._fix_capacities import UnfixableCapacitiesError, build_fixed_bounds
from tz_ps_solver_calliope._measures import (
    MeasuredOutputs,
    is_measured_series,
    list_measure_names,
    read_constants,
    write_measure_values,
)
from tz_ps_solver_calliope._solved_constraints import (
    SolvedConstraint,
    build_constraint_metadata,
    read_solved_constraints,
)
from tz_ps_solver_calliope.parameters import RunParameters, validate_run_parameters
from tz_ps_solver_calliope.placement import place_outputs
from tz_ps_solver_calliope.termination import map_termination_condition

if TYPE_CHECKING:
    import xarray as xr

logger = logging.getLogger(__name__)

_TIMESTEPS: Final = "timesteps"
_COSTS: Final = "costs"
_OPERATING_COST: Final = "cost_operation_variable"
_COST_WEIGHTS: Final = "objective_cost_weights"


@dataclass(frozen=True)
class _Solved:
    results: xr.Dataset
    objective: float
    seconds: float
    constraints: tuple[SolvedConstraint, ...]
    timesteps: pd.Index
    capacities: xr.Dataset | None = None
    """The capacities as solved, before Calliope's zero threshold, when the run fixes them."""


@dataclass(frozen=True)
class _FixedCapacities:
    bounds: tuple[SolvedParameter, ...] = ()
    metadata: dict[str, str] = field(default_factory=dict)


class _WindowNotOptimalError(Exception):
    def __init__(self, start: str, condition: str) -> None:
        super().__init__(f"the operate window starting {start} ended {condition!r}")
        self.condition = condition


def build_constraints_to_solve(network: NetworkModel) -> tuple[CompiledConstraint, ...]:
    """The network's compiled constraints, with the compiler's refusal in this solver's
    own words. Raises ``SolveError`` (``INVALID``) naming the first refused constraint,
    because a solve reports one failure."""
    try:
        return build_compiled_constraints(network)
    except UnresolvedConstraintsError as refused:
        raise SolveError(FailureReason.INVALID, detail=refused.refusals[0].detail) from refused


def solve_handover(request: SolveRequest, limits: SolveLimits | None) -> None:
    parameters = validate_run_parameters(request.params, request.method)
    document = read_input_document(request.input_handover)
    # The handover may come from a client that never ran validate(), and Calliope would
    # otherwise build a model the rules refuse.
    _validate_rules(document.model)
    is_operate = request.method == OPERATE
    if is_operate:
        _validate_operable(document.model)
    compiled = build_constraints_to_solve(document.model)
    appended = {CONSTRAINTS_MATH_NAME: build_constraint_math(compiled)} if compiled else None
    series = _read_series(request.input_handover, document.timesteps, limits)
    exported = build_model_definition(
        document.model,
        series,
        appended,
        build_constraint_data(compiled),
        mode=OPERATE if is_operate else None,
    )
    solved = (
        _run_operate(exported, parameters)
        if is_operate
        else _run_calliope(exported, parameters, compiled)
    )
    logger.info(
        "run %r solved: objective %s in %.3f seconds",
        request.solve_id,
        solved.objective,
        solved.seconds,
    )
    placed = place_outputs(solved.results, document.model)
    fixed = (
        _run_capacity_fix(
            request, document.model, place_outputs(solved.capacities, document.model).parameters
        )
        if solved.capacities is not None
        else _FixedCapacities()
    )
    output = build_output_document(
        framework_name=document.model.framework_name,
        metadata={
            OBJECTIVE: solved.objective,
            SOLVE_TIME: solved.seconds,
            **placed.metadata,
            **build_constraint_metadata(solved.constraints),
            **fixed.metadata,
        },
        timesteps=document.timesteps,
        parameters=[*placed.parameters, *fixed.bounds],
    )
    solved_network = SolvedNetwork(output, tuple(placed.frames))
    if request.output_handover.run_values is None:
        write_output_handover(request.output_handover, solved_network, limits)
        return
    held = HeldSeries(
        tuple(
            WideFrame(component_type, attribute, frame)
            for (component_type, attribute), frame in {
                **series,
                **{(frame.component_type, frame.attribute): frame.frame for frame in placed.frames},
            }.items()
            if is_measured_series(component_type, attribute)
        )
    )
    outputs = MeasuredOutputs(document.model, _build_constants(placed.parameters), held, limits)
    constraint_values = build_constraint_values(
        document.model, solved.constraints, solved.timesteps
    )
    handover = request.output_handover
    with (
        open_connection(handover, limits) as connection,
        open_run_value_parts(connection, limits) as parts,
    ):
        write_measure_values(outputs, parts)
        parts.write_part(constraint_values)
        solved_network = replace(solved_network, run_values=parts, measures=list_measure_names())
        write_output_handover_through(connection, handover, solved_network)


def _run_capacity_fix(
    request: SolveRequest, model: NetworkModel, optima: Sequence[SolvedParameter]
) -> _FixedCapacities:
    """From this plan's optima, never the results the version holds. A capacity the fix
    cannot bound keeps the plan's results and fixes nothing."""
    _write_log(request, "Fixing each capacity at the optimum the plan found")
    try:
        bounds = build_fixed_bounds(model, optima)
    except UnfixableCapacitiesError as refused:
        _write_log(request, f"Fixed no capacity: {refused}")
        return _FixedCapacities(metadata={CAPACITIES_NOT_FIXED: str(refused)})
    if not bounds:
        _write_log(request, "Fixed no capacity: each was already bounded at its optimum")
        return _FixedCapacities()
    noun = "bound" if len(bounds) == 1 else "bounds"
    _write_log(request, f"Wrote {len(bounds)} capacity {noun}")
    return _FixedCapacities(
        tuple(bounds), {build_fix_applied_key(FIX_OPTIMAL_CAPACITIES): "capacities"}
    )


def _write_log(request: SolveRequest, text: str) -> None:
    request.log.write([LogLine(at=datetime.now(UTC), source=LogSource.CONDUCTOR, text=text)])


def write_measures_of_solved(request: MeasuresRequest, limits: SolveLimits | None) -> None:
    """Reads one window of the measured series at a time, never the whole handover."""
    document = read_input_document(request.handover)
    constants = read_constants(document.model)
    with (
        open_connection(request.handover, limits) as connection,
        open_run_value_parts(connection, limits) as parts,
    ):
        series = open_handover_series(connection, document.timesteps, is_measured_series)
        outputs = MeasuredOutputs(document.model, constants, series, limits)
        write_measure_values(outputs, parts, request.measures)
        write_run_values(request.handover, parts, list_measure_names(request.measures))


def _build_constants(
    parameters: Sequence[SolvedParameter],
) -> dict[tuple[str, str], dict[str, float]]:
    constants: dict[tuple[str, str], dict[str, float]] = {}
    for placed in parameters:
        holder = (placed.component_type, placed.component_name)
        constants.setdefault(holder, {})[placed.parameter.attribute] = float(
            placed.parameter.values[0]
        )
    return constants


def _validate_operable(model: NetworkModel) -> None:
    """The version may have changed since the run was submitted, on a warehouse that keeps
    one version."""
    framework = CalliopeFramework()
    operate = next(method for method in CALLIOPE_METHODS if method.name == OPERATE)
    for precondition in operate.preconditions:
        if precondition.name != HAS_RESULTS.name and not framework.is_precondition_met(
            precondition, model
        ):
            raise SolveError(FailureReason.INVALID, detail=precondition.unmet_detail)
    if model.constraints:
        raise SolveError(
            FailureReason.INVALID,
            detail="operate solves one window at a time, so it applies no custom constraint; "
            "remove the custom constraints, or run plan",
        )


def _validate_rules(model: NetworkModel) -> None:
    problems = list_network_problems(model)
    if problems:
        detail = "; ".join(f"{problem.location}: {problem.message}" for problem in problems)
        raise SolveError(FailureReason.SOLVER_ERROR, detail=f"the network breaks a rule: {detail}")


def _read_series(
    handover: NetworkHandover, timesteps: list[str], limits: SolveLimits | None
) -> dict[SeriesKey, pd.DataFrame]:
    with open_connection(handover, limits) as connection:
        return {
            (wide.component_type, wide.attribute): wide.frame
            for wide in read_wide_frames(connection, timesteps)
        }


def _run_calliope(
    exported: CalliopeModelDefinition,
    parameters: RunParameters,
    compiled: tuple[CompiledConstraint, ...],
) -> _Solved:
    model = _read_model(exported)
    started = time.monotonic()
    _build_and_solve(model, parameters)
    seconds = time.monotonic() - started
    _validate_termination(model)
    objective = float(model.results[model.config.build.objective])
    return _Solved(
        model.results,
        objective,
        seconds,
        read_solved_constraints(model, compiled),
        model.inputs.timesteps.to_index(),
        _read_capacities(model) if parameters.fixes_capacities else None,
    )


def _read_capacities(model: calliope.model.Model) -> xr.Dataset:
    backend = model.backend
    solved = {
        name: backend.get_variable(name, as_backend_objs=False).astype(float)
        for name in CAPACITY_FAMILIES
        if name in backend.variables
    }
    return model.results.drop_vars(list(model.results.data_vars)).assign(solved)


def _run_operate(exported: CalliopeModelDefinition, parameters: RunParameters) -> _Solved:
    """Calliope's ``results[objective]`` in operate holds each window's own objective, over
    its horizon, at each of the window's timesteps, so the objective is the operating cost
    of the dispatch the windows kept, as each class of cost is weighted in the objective."""
    model = _read_model(exported)
    started = time.monotonic()
    try:
        _build_and_solve_each_window(model, parameters)
    except _WindowNotOptimalError as error:
        reason = map_termination_condition(error.condition) or FailureReason.SOLVER_ERROR
        raise SolveError(reason, detail=str(error)) from error
    except MemoryError:
        raise
    except Exception as error:
        raise _as_solve_error(error) from error
    seconds = time.monotonic() - started
    _validate_termination(model)
    return _Solved(
        _remove_window_values(model.results),
        _calculate_operating_cost(model),
        seconds,
        (),
        model.inputs.timesteps.to_index(),
    )


def _build_and_solve_each_window(model: calliope.model.Model, parameters: RunParameters) -> None:
    """Calliope's rolling horizon carries on past a window that is not optimal and then
    fails to join the windows, so each window's solve is checked as it ends. The last,
    shorter window is solved on a backend that ``build(force=True)`` makes anew, so
    ``build`` sets the check again."""
    model.build(backend=parameters.backend, operate=parameters.operate)
    starts = [
        pd.Timestamp(start).strftime("%Y-%m-%d %H:%M") for start in model.inputs.windowsteps.values
    ]
    solved = itertools.count()

    def set_window_check(backend: Any) -> None:
        solve: Callable[..., xr.Dataset] = backend._solve

        def solve_one_window(*args: Any, **kwargs: Any) -> xr.Dataset:
            results = solve(*args, **kwargs)
            start = starts[next(solved)]
            condition = str(results.attrs.get("termination_condition", ""))
            if map_termination_condition(condition) is not None:
                raise _WindowNotOptimalError(start, condition)
            return results

        backend._solve = solve_one_window

    build = model.build

    def build_and_watch(*args: Any, **kwargs: Any) -> None:
        build(*args, **kwargs)
        set_window_check(model.backend)

    set_window_check(model.backend)
    model.build = build_and_watch  # type: ignore[method-assign]
    model.solve(**parameters.solve)


def _validate_termination(model: calliope.model.Model) -> None:
    condition = str(model.runtime.termination_condition)
    reason = map_termination_condition(condition)
    if reason is not None:
        raise SolveError(reason, detail=f"calliope solve ended {condition!r}")


def _remove_window_values(results: xr.Dataset) -> xr.Dataset:
    """Calliope joins the windows along the timesteps, so a value not over the timesteps,
    which describes one window alone, comes back over them."""
    entries = load_registry().entries
    dropped = [
        name
        for name in results.data_vars
        if _TIMESTEPS in results[name].dims
        and (entry := entries.get(str(name))) is not None
        and _TIMESTEPS not in entry.foreach
    ]
    return results.drop_vars(dropped)


def _calculate_operating_cost(model: calliope.model.Model) -> float:
    if _OPERATING_COST not in model.results:
        return 0.0
    cost = model.results[_OPERATING_COST]
    by_class = cost.sum([dimension for dimension in cost.dims if dimension != _COSTS])
    if _COST_WEIGHTS in model.inputs and _COSTS in by_class.dims:
        weights = model.inputs[_COST_WEIGHTS]
        default = load_registry().entries[_COST_WEIGHTS].default
        weight = float(default) if isinstance(default, (int, float)) else 1.0
        by_class = by_class * weights.reindex({_COSTS: by_class[_COSTS]}).fillna(weight)
    return float(by_class.sum())


def _read_model(exported: CalliopeModelDefinition) -> calliope.model.Model:
    try:
        return build_calliope_model(exported)
    except MemoryError:
        raise
    except Exception as error:
        raise _as_solve_error(error) from error


def _build_and_solve(model: calliope.model.Model, parameters: RunParameters) -> None:
    try:
        model.build(backend=parameters.backend)
        model.solve(**parameters.solve)
    except MemoryError:
        raise
    except Exception as error:
        raise _as_solve_error(error) from error


def _as_solve_error(error: Exception) -> SolveError:
    """Every failure inside Calliope's read, build or solve is about the model or a run
    parameter a person wrote, so it is a solver error that names Calliope's reason."""
    return SolveError(FailureReason.SOLVER_ERROR, detail=f"calliope refused the model: {error}")
