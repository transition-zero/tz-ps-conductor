from __future__ import annotations

from collections.abc import Callable, Mapping

from tz_ps_datawarehouse import RunValuesNotKeptError
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    CellRow,
    CellValues,
    ComponentModel,
    ConstraintResult,
    Dimension,
    GlobalConstraintResult,
    NetworkModel,
    NetworkStatus,
    Outcome,
    Parameter,
    RunResult,
    RunValueGroup,
    RunValueKind,
    RunValuesQuery,
    RunValueTable,
    build_constraint_binding_key,
    build_constraint_dual_key,
    build_constraint_slack_key,
    build_constraint_value_key,
    build_global_constraint_not_applied_key,
    list_global_constraint_names,
)
from tz_ps_models.job import FailureReason
from tz_ps_models.run_result import RunAttribute

RunValuesReader = Callable[[RunValuesQuery], RunValueTable]
"""Reads the run values of the version ``network`` is; raises ``RunValuesNotKeptError``
where the warehouse keeps none."""

_NO_CELLS = CellValues(dimensions=(), rows=())

_CELL_KINDS = (RunValueKind.VALUE, RunValueKind.SLACK, RunValueKind.DUAL, RunValueKind.BINDING)


def build_run_result(
    network: NetworkModel, read_run_values: RunValuesReader | None = None
) -> RunResult:
    """Without ``read_run_values``, or where the warehouse keeps none, a constraint with a
    row per cell is left out. Where it keeps some, such a constraint it holds no row of is
    reported with a dual of None and no cells."""
    return RunResult(
        framework_name=network.framework_name,
        timesteps=network.timesteps,
        dimensions=network.dimensions,
        attributes=tuple(
            RunAttribute(name=name, value=number)
            for name, value in network.metadata.items()
            if (number := _as_number(value)) is not None
        ),
        result_parameters={
            component.component_key: outputs
            for component in network.components
            if (outputs := _list_output_parameters(network, component))
        },
        constraints=tuple(_list_constraint_results(network, read_run_values)),
        global_constraints=tuple(_list_global_constraint_results(network)),
    )


def _list_constraint_results(
    network: NetworkModel, read_run_values: RunValuesReader | None
) -> list[ConstraintResult]:
    cells = _read_constraint_cells(network, read_run_values)
    results = []
    for constraint in network.constraints:
        binding = network.metadata.get(build_constraint_binding_key(constraint.name))
        if isinstance(binding, bool):
            results.append(
                _build_single_row_result(network, constraint.name, binding, is_global=False)
            )
        elif cells is not None:
            results.append(
                ConstraintResult(
                    name=constraint.name,
                    value=cells.get((RunValueKind.VALUE, constraint.name)),
                    slack=cells.get((RunValueKind.SLACK, constraint.name)),
                    dual=cells.get((RunValueKind.DUAL, constraint.name)),
                    binding=cells.get((RunValueKind.BINDING, constraint.name), _NO_CELLS),
                )
            )
    return results


def _list_global_constraint_results(network: NetworkModel) -> list[GlobalConstraintResult]:
    results = []
    for name in list_global_constraint_names(network.metadata):
        detail = network.metadata.get(build_global_constraint_not_applied_key(name))
        if isinstance(detail, str):
            results.append(
                GlobalConstraintResult(
                    name=name,
                    value=None,
                    slack=None,
                    dual=None,
                    binding=False,
                    is_applied=False,
                    detail=detail,
                )
            )
            continue
        binding = network.metadata[build_constraint_binding_key(name, is_global=True)]
        if isinstance(binding, bool):
            applied = _build_single_row_result(network, name, binding, is_global=True)
            results.append(
                GlobalConstraintResult(**applied.model_dump(), is_applied=True, detail=None)
            )
    return results


def _build_single_row_result(
    network: NetworkModel, name: str, binding: bool, *, is_global: bool
) -> ConstraintResult:
    metadata = network.metadata
    return ConstraintResult(
        name=name,
        value=_as_number(metadata.get(build_constraint_value_key(name, is_global=is_global))),
        slack=_as_number(metadata.get(build_constraint_slack_key(name, is_global=is_global))),
        dual=_as_number(metadata.get(build_constraint_dual_key(name, is_global=is_global))),
        binding=binding,
    )


def _read_constraint_cells(
    network: NetworkModel, read_run_values: RunValuesReader | None
) -> Mapping[tuple[RunValueKind, str], CellValues] | None:
    """Read only for the constraints the metadata does not report, which are those with a
    row per cell. None where there is nothing to read them from."""
    names = frozenset(
        constraint.name
        for constraint in network.constraints
        if build_constraint_binding_key(constraint.name) not in network.metadata
    )
    if read_run_values is None or not names:
        return None
    cells: dict[tuple[RunValueKind, str], list[RunValueGroup]] = {}
    try:
        for kind in _CELL_KINDS:
            table = read_run_values(
                RunValuesQuery(
                    kind=kind,
                    names=names,
                    group_by=(COMPONENT_TYPE_KEY, COMPONENT_KEY),
                    is_over_time=True,
                )
            )
            for group in table.groups:
                cells.setdefault((kind, group.name), []).append(group)
    except RunValuesNotKeptError:
        return None
    return {key: _build_cell_values(groups) for key, groups in cells.items()}


def _build_cell_values(groups: list[RunValueGroup]) -> CellValues:
    rows = tuple(
        CellRow(
            component_type=group.group[0],
            component=group.group[1],
            total=group.total,
            values=group.values,
        )
        for group in groups
    )
    dimensions = (
        *((Dimension.COMPONENTS,) if any(row.component is not None for row in rows) else ()),
        *((Dimension.TIME,) if any(row.values is not None for row in rows) else ()),
    )
    return CellValues(dimensions=dimensions, rows=rows)


def _as_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _list_output_parameters(
    network: NetworkModel, component: ComponentModel
) -> tuple[Parameter, ...]:
    declared = network.find_component_type(component.component_type)
    if declared is None:
        return ()
    return tuple(
        parameter
        for parameter in component.parameters
        if declared.is_output_attribute(parameter.attribute)
    )


def as_network_status(outcome: Outcome) -> NetworkStatus:
    if outcome.is_success:
        return NetworkStatus.SUCCEEDED
    if outcome.failure_reason is FailureReason.INFEASIBLE:
        return NetworkStatus.INFEASIBLE
    if outcome.failure_reason is FailureReason.INVALID:
        return NetworkStatus.INVALID
    return NetworkStatus.FAILED
