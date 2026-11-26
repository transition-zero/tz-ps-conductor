from __future__ import annotations

from pathlib import Path

import calliope.model
import pandas as pd
from tz_ps_calliope.conductor_attribute import CONDUCTOR_ATTRIBUTE, serialize_conductor_attribute
from tz_ps_calliope.export import CalliopeModelDefinition, SeriesKey, build_model_definition
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME
from tz_ps_models import FailureReason, NetworkModel
from tz_ps_models.network_export import build_undated_timesteps_problem
from tz_ps_ports import SolveError

from tz_ps_files_calliope.calliope_model import build_calliope_model
from tz_ps_files_calliope.custom_constraints import (
    build_compiled_constraints,
    build_constraint_data,
    build_constraint_math,
)


def write_calliope_netcdf(model: NetworkModel, path: Path) -> None:
    """Raises ``SolveError``: ``INVALID`` for a constraint that does not resolve on Calliope
    or a timestep that is not a date, and ``SOLVER_ERROR`` with Calliope's reason for a
    network that Calliope refuses."""
    _validate_each_timestep_is_a_date(model.timesteps)
    calliope_model = _build_model(_build_definition(model))
    calliope_model.inputs.attrs[CONDUCTOR_ATTRIBUTE] = serialize_conductor_attribute(model)
    calliope_model.to_netcdf(path)  # type: ignore[no-untyped-call]


def _validate_each_timestep_is_a_date(timesteps: tuple[str, ...]) -> None:
    """Calliope indexes by date, so a label such as ``h0`` has nowhere to go. A label that is
    a date in another form, such as ``2005-01-01T00:00:00``, is written as Calliope writes a
    date and comes back from the ``conductor`` attribute."""
    for timestep in timesteps:
        try:
            pd.Timestamp(timestep)
        except ValueError as error:
            diagnosis = f"Calliope needs a date for each timestep, and `{timestep}` is not one"
            raise SolveError(
                FailureReason.INVALID,
                detail=f"{diagnosis}.",
                problems=(build_undated_timesteps_problem(diagnosis),),
            ) from error


def _build_definition(model: NetworkModel) -> CalliopeModelDefinition:
    compiled = build_compiled_constraints(model)
    appended = {CONSTRAINTS_MATH_NAME: build_constraint_math(compiled)} if compiled else None
    return build_model_definition(
        model, _build_input_series(model), appended, build_constraint_data(compiled)
    )


def _build_input_series(model: NetworkModel) -> dict[SeriesKey, pd.DataFrame]:
    """One frame for each type and attribute, a column for each component, as a solve reads
    them from its input. A solved version's outputs are left out."""
    columns: dict[SeriesKey, dict[str, object]] = {}
    for identity, values in model.iterate_series_values():
        declared = model.find_component_type(identity.component_type)
        if declared is None or not declared.is_output_attribute(identity.attribute):
            key = (identity.component_type, identity.attribute)
            columns.setdefault(key, {})[identity.component_name] = values
    return {key: pd.DataFrame(held) for key, held in columns.items()}


def _build_model(definition: CalliopeModelDefinition) -> calliope.model.Model:
    try:
        return build_calliope_model(definition)
    except MemoryError:
        raise
    except Exception as error:
        raise SolveError(
            FailureReason.SOLVER_ERROR, detail=f"calliope refused the model: {error}"
        ) from error
