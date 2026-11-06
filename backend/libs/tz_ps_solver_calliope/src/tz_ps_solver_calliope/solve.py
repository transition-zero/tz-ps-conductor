"""One solve: the input handover in, Calliope in between, the output handover out."""

from __future__ import annotations

import logging
import tempfile
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

import calliope.model
import pandas as pd
import yaml
from tz_ps_calliope.export import CalliopeModelDefinition, SeriesKey, build_model_definition
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME, list_network_problems
from tz_ps_models import OBJECTIVE, SOLVE_TIME, FailureReason, NetworkModel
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


@dataclass(frozen=True)
class _Solved:
    results: xr.Dataset
    objective: float
    seconds: float
    constraints: tuple[SolvedConstraint, ...]
    timesteps: pd.Index


def solve_handover(request: SolveRequest, limits: SolveLimits | None) -> None:
    parameters = validate_run_parameters(request.params)
    document = read_input_document(request.input_handover)
    # The handover may come from a client that never ran validate(), and Calliope would
    # otherwise build a model the rules refuse.
    _validate_rules(document.model)
    compiled = compile_constraints(document.model)
    appended = {CONSTRAINTS_MATH_NAME: build_constraint_math(compiled)} if compiled else None
    series = _read_series(request.input_handover, document.timesteps, limits)
    exported = build_model_definition(
        document.model, series, appended, build_constraint_data(compiled)
    )
    solved = _run_calliope(exported, parameters, compiled)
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
    condition = str(model.runtime.termination_condition)
    reason = map_termination_condition(condition)
    if reason is not None:
        raise SolveError(reason, detail=f"calliope solve ended {condition!r}")
    objective = float(model.results[model.config.build.objective])
    return _Solved(
        model.results,
        objective,
        seconds,
        read_solved_constraints(model, compiled),
        model.inputs.timesteps.to_index(),
    )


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
