"""One solve: the input handover in, Calliope in between, the output handover out."""

from __future__ import annotations

import itertools
import logging
import tempfile
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

import calliope.model
import pandas as pd
import yaml
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.export import CalliopeModelDefinition, SeriesKey, build_model_definition
from tz_ps_calliope.methods import CALLIOPE_METHODS, OPERATE
from tz_ps_calliope.registry import load_registry
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME, list_network_problems
from tz_ps_models import OBJECTIVE, SOLVE_TIME, FailureReason, MethodPrecondition, NetworkModel
from tz_ps_ports import MeasuresRequest, NetworkHandover, SolveError, SolveLimits, SolveRequest
from tz_ps_solver_support import (
    SolvedNetwork,
    SolvedParameter,
    build_output_document,
    open_connection,
    read_input_document,
    read_wide_frames,
    write_output_handover,
    write_run_values,
)

from tz_ps_solver_calliope._constraint_values import build_constraint_values
from tz_ps_solver_calliope._custom_constraints import (
    CompiledConstraint,
    SolvedConstraint,
    build_constraint_data,
    build_constraint_math,
    build_constraint_metadata,
    compile_constraints,
    read_solved_constraints,
)
from tz_ps_solver_calliope._measures import (
    SolvedOutputs,
    build_measure_values,
    list_measure_names,
    read_constants,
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


class _WindowNotOptimalError(Exception):
    def __init__(self, start: str, condition: str) -> None:
        super().__init__(f"the operate window starting {start} ended {condition!r}")
        self.condition = condition


def solve_handover(request: SolveRequest, limits: SolveLimits | None) -> None:
    parameters = validate_run_parameters(request.params, request.method)
    document = read_input_document(request.input_handover)
    # The handover may come from a client that never ran validate(), and Calliope would
    # otherwise build a model the rules refuse.
    _validate_rules(document.model)
    is_operate = request.method == OPERATE
    if is_operate:
        _validate_operable(document.model)
    compiled = compile_constraints(document.model)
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
    output = build_output_document(
        framework_name=document.model.framework_name,
        metadata={
            OBJECTIVE: solved.objective,
            SOLVE_TIME: solved.seconds,
            **placed.metadata,
            **build_constraint_metadata(solved.constraints),
        },
        timesteps=document.timesteps,
        parameters=placed.parameters,
    )
    solved_network = SolvedNetwork(output, tuple(placed.frames))
    if request.output_handover.run_values is not None:
        outputs = SolvedOutputs(
            document.model,
            _build_constants(placed.parameters),
            {
                **series,
                **{(frame.component_type, frame.attribute): frame.frame for frame in placed.frames},
            },
            len(document.timesteps),
        )
        measure_values = build_measure_values(outputs)
        constraint_values = build_constraint_values(
            document.model, solved.constraints, solved.timesteps
        )
        run_values = (
            measure_values
            if constraint_values.empty
            else pd.concat([measure_values, constraint_values], ignore_index=True)
        )
        solved_network = replace(
            solved_network, run_values=run_values, measures=list_measure_names()
        )
    write_output_handover(request.output_handover, solved_network, limits)


def write_measures_of_solved(request: MeasuresRequest, limits: SolveLimits | None) -> None:
    document = read_input_document(request.handover)
    outputs = SolvedOutputs(
        document.model,
        read_constants(document.model),
        _read_series(request.handover, document.timesteps, limits),
        len(document.timesteps),
    )
    write_run_values(
        request.handover,
        build_measure_values(outputs, request.measures),
        list_measure_names(request.measures),
        limits,
    )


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
        if precondition is not MethodPrecondition.HAS_RESULTS and not (
            framework.is_precondition_met(precondition, model)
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
    )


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
    # Calliope takes a definition path's parent only when it names an existing file, so
    # the directory the maths files are in is passed, not a model.yaml inside it.
    with tempfile.TemporaryDirectory() as directory:
        _write_math_files(Path(directory), exported.math_files)
        try:
            model: calliope.model.Model = calliope.model.read_dict(
                exported.definition,
                data_table_dfs=exported.data_tables,
                definition_path=directory,
            )
        except MemoryError:
            raise
        except Exception as error:
            raise _as_solve_error(error) from error
    return model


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


def _write_math_files(directory: Path, math_files: Mapping[str, Mapping[str, Any]]) -> None:
    """Each path is built from a maths name that the `Global.math` check has already shown to be one
    snake_case word, so none leaves ``directory``."""
    for relative, content in math_files.items():
        path = directory / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(yaml.safe_dump(dict(content), sort_keys=False), encoding="utf-8")
