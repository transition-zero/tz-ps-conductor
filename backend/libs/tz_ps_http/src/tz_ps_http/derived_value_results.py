"""Derived values as ``GET …/results/derived-values`` and ``GET /runs/{id}/derived-values``
answer them, and a reference as ``POST …/expressions:preview`` does."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from tz_ps_models import (
    ConstraintProblem,
    DerivedValueResult,
    DerivedValueResults,
    Dimension,
    ExtendedFloat,
    ProblemSeverity,
    ReferencePreview,
)
from tz_ps_models.expressions import Cells
from tz_ps_models.values import normalise_extended_float

from tz_ps_http.schemas import (
    ConstraintCheckProblem,
    DerivedValueCellRow,
    DerivedValueCells,
    ExpressionPreview,
    PreviewedComponent,
    UnavailableMeasure,
)
from tz_ps_http.schemas import DerivedValueResult as DerivedValueResultBody
from tz_ps_http.schemas import DerivedValueResults as DerivedValueResultsBody


@dataclass(frozen=True)
class LiveEvaluationLimits:
    max_values: int
    max_components: int


def build_expression_preview(preview: ReferencePreview) -> ExpressionPreview:
    problem = preview.problem
    return ExpressionPreview(
        version_id=preview.record.version.version_id,
        timesteps=list(preview.record.timesteps[: preview.timestep_count]),
        matched=preview.matched,
        components=[
            PreviewedComponent(component_type=component_type, component=name)
            for component_type, name in preview.components
        ],
        value=None if preview.cells is None else build_derived_value_cells(preview.cells),
        problem=None if problem is None else _build_problem(problem),
    )


def _build_problem(problem: ConstraintProblem) -> ConstraintCheckProblem:
    return ConstraintCheckProblem(
        severity=ProblemSeverity.ERROR,
        message=problem.message,
        position=problem.position,
        end=problem.end,
    )


def build_derived_value_results(
    results: DerivedValueResults,
    measures_computing: Sequence[str] = (),
    measures_unavailable: Sequence[UnavailableMeasure] = (),
    *,
    live_limits: LiveEvaluationLimits,
) -> DerivedValueResultsBody:
    record = results.record
    component_count = sum(record.component_counts.values())
    value_count = component_count * len(record.timesteps)
    return DerivedValueResultsBody(
        version_id=record.version.version_id,
        authoring_run_id=record.version.authoring_run_id,
        timesteps=list(record.timesteps),
        derived_values=[_build_result(result) for result in results.results],
        measures_computing=list(measures_computing),
        measures_unavailable=list(measures_unavailable),
        is_live=value_count <= live_limits.max_values
        and component_count <= live_limits.max_components,
    )


def _build_result(result: DerivedValueResult) -> DerivedValueResultBody:
    held = result.derived_value
    problem = result.problem
    return DerivedValueResultBody(
        name=held.name,
        expression=held.expression,
        unit=held.unit,
        description=held.description,
        value=None if result.cells is None else build_derived_value_cells(result.cells),
        problem=None if problem is None else _build_problem(problem),
    )


def build_derived_value_cells(cells: Cells) -> DerivedValueCells:
    dimensions = [
        *([Dimension.COMPONENTS] if cells.components is not None else []),
        *([Dimension.TIME] if cells.has_time else []),
    ]
    names = cells.components if cells.components is not None else (None,)
    types = cells.component_types or (None,) * len(names)
    totals = cells.calculate_totals()
    rows = []
    for row, (component_type, name) in enumerate(zip(types, names, strict=True)):
        listed: list[ExtendedFloat | None] = [
            normalise_extended_float(float(value)) if held else None
            for value, held in zip(
                cells.values[row].tolist(), cells.is_held[row].tolist(), strict=True
            )
        ]
        total = totals[row]
        rows.append(
            DerivedValueCellRow(
                component_type=component_type,
                component=name,
                total=None if total is None else normalise_extended_float(total),
                values=listed if cells.has_time else None,
            )
        )
    return DerivedValueCells(dimensions=dimensions, rows=rows)
